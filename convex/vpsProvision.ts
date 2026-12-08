"use node";
import { randomBytes } from "node:crypto";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { decryptSecret } from "../worker/src/hosted/secrets";
import {
  fetchRunnerPackage,
  machineJson,
} from "../worker/src/machines/daytonaSetup";
import {
  connectVps,
  shellQuote,
  VpsSetupError,
} from "../worker/src/machines/vpsSsh";
import { vpsLogin, vpsEndpoint } from "../worker/src/machines/vpsInput";
import {
  vpsInstallScript,
  vpsPaths,
  vpsFailureMessage,
} from "../worker/src/machines/vpsInstall";
import {
  digest,
  publicHttps,
  verifyResponse,
} from "../worker/src/machines/transport";
import { sealCredential } from "../worker/src/shared/credentialEnvelope";

const refs = (internal as any).vpsSetup;
export const run = internalAction({
  args: { id: v.id("vpsSetups"), generation: v.number() },
  handler: async (ctx, args) => {
    const setup = await ctx.runMutation(refs.claim, args);
    if (!setup) return;
    const lease = { ...args, lease: setup.lease };
    const advance = (phase: string, message: string, patch = {}) =>
      ctx.runMutation(refs.advance, { ...lease, phase, message, ...patch });
    let ssh: Awaited<ReturnType<typeof connectVps>> | undefined;
    try {
      await ctx.runQuery(refs.context, lease);
      const login = vpsLogin(
        JSON.parse(
          decryptSecret(
            setup.encryptedSecret,
            process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!,
            {
              environment: process.env.SOFTBOX_ENVIRONMENT!,
              ownerId: setup.ownerId,
              provider: "vps-setup",
            },
          ),
        ),
      );
      if (
        login.host !== setup.host ||
        login.port !== setup.port ||
        login.username !== setup.username ||
        vpsEndpoint(login.host) !== setup.endpoint
      )
        throw new VpsSetupError("ssh");
      ssh = await connectVps(login, setup.hostKey);
      // Recheck ownership after every potentially slow external connection.
      await ctx.runQuery(refs.context, lease);
      if (!setup.hostKey) {
        try {
          if ((await ssh.command("id -u")) !== "0") throw new Error();
        } catch {
          throw new VpsSetupError("admin");
        }
        await advance("package", "Preparing the Softbox installer…", {
          hostKey: ssh.hostKey,
        });
        return;
      }
      if (setup.phase === "package") {
        const { bytes, sha256 } = await fetchRunnerPackage(
          process.env.SOFTBOX_ENVIRONMENT!,
        );
        const packageId = await ctx.storage.store(
          new Blob([new Uint8Array(bytes)], { type: "application/gzip" }),
        );
        await advance(
          "installing",
          "Installing Softbox. This can take several minutes…",
          { packageId, packageHash: sha256 },
        );
        return;
      }
      const p = vpsPaths(setup.installation);
      const cli = `docker exec ${p.runner} node /opt/softbox/runner.mjs`;
      if (setup.phase === "installing") {
        await ssh.command(
          `umask 077; test ! -L ${p.directory} && mkdir -p ${p.directory}`,
        );
        const status = await ssh.command(
          `cd ${p.directory} && if test -f installed.json; then echo installed; elif ! flock -n install.lock true; then echo building; elif test -f failed && test "$(cat attempt)" = '${args.generation}'; then cat failed; else echo idle; fi`,
        );
        if (status === "installed") {
          await advance("pairing", "Connecting this server to your account…");
          return;
        }
        if (status !== "building" && status !== "idle")
          throw new VpsSetupError(status);
        if (status === "idle") {
          const packageUrl = await ctx.storage.getUrl(setup.packageId);
          const script = vpsInstallScript({
            installation: setup.installation,
            host: setup.host,
            packageUrl: packageUrl!,
            packageHash: setup.packageHash,
            generation: args.generation,
          });
          await ctx.runQuery(refs.context, lease);
          await ssh.command(
            `umask 077; cat > ${p.directory}/bootstrap.sh`,
            script,
          );
          await ssh.command(
            `cd ${p.directory} && nohup sh bootstrap.sh > install.log 2>&1 < /dev/null &`,
          );
        }
        await advance(
          "installing",
          "Installing Softbox. This can take several minutes…",
        );
        return;
      }
      if (setup.phase === "pairing") {
        let paired = machineJson(await ssh.command(`${cli} pair-status`));
        if (!paired) {
          // A stopped/failed attempt invalidates its invitation. Generate a new
          // one on resume while retaining this installation's encryption key.
          await ssh.command(`rm -f ${p.root}/credentials/pairing.json`);
          const invitation = machineJson(
            await ssh.command(`${cli} pair-prepare`),
          );
          await ctx.runMutation(refs.approve, {
            ...lease,
            codeHash: invitation.codeHash,
            fingerprint: invitation.fingerprint,
          });
          const url = process.env.CONVEX_CLOUD_URL!;
          if (!/^https:\/\/[a-z0-9-]+\.convex\.cloud$/.test(url))
            throw new Error("Hosted deployment missing");
          await ssh.command(`${cli} pair-finish ${shellQuote(url)}`);
          paired = machineJson(await ssh.command(`${cli} pair-status`));
        }
        if (
          paired.workspaceId !== setup.workspaceId ||
          paired.url !== process.env.CONVEX_CLOUD_URL
        )
          throw new Error("Machine owner mismatch");
        await ctx.runQuery(refs.context, lease);
        await ssh.command(`docker restart ${p.runner}`);
        await advance(
          "checking",
          "Checking the secure connection and loading your desktop…",
          { machineId: paired.machineId },
        );
        return;
      }
      if (setup.phase === "checking") {
        const { machine } = await ctx.runQuery(refs.context, lease);
        if (
          !machine?.credentialPublicKey ||
          machine.connectionStatus !== "ready" ||
          !machine.heartbeatAt ||
          Date.now() - machine.heartbeatAt > 90000
        ) {
          await advance("checking", "Waiting for the runner to report ready…");
          return;
        }
        // Verify real public HTTPS plus the paired machine's encrypted response;
        // a heartbeat or somebody else's service on 443 is not sufficient.
        const nonce = randomBytes(32).toString("hex"),
          proof = randomBytes(32).toString("hex");
        const grant = await ctx.runMutation(
          (internal as any).vpsSetup.healthGrant,
          { ...lease, nonceHash: digest(nonce), bodyHash: digest("") },
        );
        const envelope = await sealCredential(
          JSON.parse(machine.credentialPublicKey),
          {
            ...grant,
            nonce,
            proof,
            path: "/healthz",
            method: "GET",
            bodyHash: digest(""),
            body: "",
          },
        );
        try {
          const response = await publicHttps(
            new URL(`${setup.endpoint}/__softbox/request`),
            { "Content-Type": "application/jose" },
            "POST",
            envelope,
          );
          verifyResponse(proof, response);
          if (
            response.status !== 200 ||
            !JSON.parse(response.body.toString()).ready
          )
            throw new Error("Not ready");
        } catch {
          if (setup.checkingAt && Date.now() - setup.checkingAt > 5 * 60_000)
            throw new VpsSetupError("https");
          await advance(
            "checking",
            "Waiting for HTTPS. Your server must accept incoming connections on ports 80 and 443…",
          );
          return;
        }
        await ctx.runMutation(refs.finish, lease);
        return;
      }
      throw new Error("Unsupported setup phase");
    } catch (error) {
      const code =
        error instanceof VpsSetupError
          ? error.code
          : setup.phase === "package"
            ? "package"
            : "unknown";
      // Never log provider errors, SSH output, action arguments or credentials.
      await ctx
        .runMutation(refs.finish, { ...lease, error: vpsFailureMessage(code) })
        .catch(() => {});
    } finally {
      ssh?.close();
    }
  },
});
