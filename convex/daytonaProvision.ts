"use node";
import { Daytona } from "@daytona/sdk";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { decryptSecret } from "../worker/src/hosted/secrets";
import {
  createSetupSandbox,
  command,
  machineJson,
  fetchRunnerPackage,
  setupRoot,
  runnerContainer,
} from "../worker/src/machines/daytonaSetup";

const refs = (internal as any).daytonaSetup;
export const run = internalAction({
  args: { id: v.id("daytonaSetups"), generation: v.number() },
  handler: async (ctx, args) => {
    const setup = await ctx.runMutation(refs.claim, args);
    if (!setup) return;
    const lease = { ...args, lease: setup.lease };
    const advance = (phase: string, message: string, patch = {}) =>
      ctx.runMutation(refs.advance, { ...lease, phase, message, ...patch });
    try {
      const context = await ctx.runQuery(refs.context, lease);
      if (setup.phase === "package") {
        const { bytes, sha256 } = await fetchRunnerPackage(
          process.env.SOFTBOX_ENVIRONMENT!,
        );
        const packageId = await ctx.storage.store(
          new Blob([new Uint8Array(bytes)], { type: "application/gzip" }),
        );
        await advance("creating", "Creating your Daytona machine…", {
          packageId,
          packageHash: sha256,
        });
        return;
      }
      const apiKey = decryptSecret(
        context.encryptedSecret,
        process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!,
        {
          environment: process.env.SOFTBOX_ENVIRONMENT!,
          ownerId: setup.ownerId,
          provider: "daytona",
        },
      );
      const client = new Daytona({ apiKey });
      const name = `softbox-${setup._id}`;
      if (setup.phase === "creating") {
        const sandbox = await createSetupSandbox(client, name);
        await advance(
          "installing",
          "Installing Softbox. This can take several minutes…",
          { sandboxId: sandbox.id },
        );
        return;
      }
      const sandbox = await client.get(setup.sandboxId);
      if (sandbox.labels?.["softbox-setup"] !== name)
        throw new Error("Sandbox identity mismatch");
      if (sandbox.state !== "started") await sandbox.start(90);
      // Revalidate after network waits; a disconnected key/machine must not be adopted.
      await ctx.runQuery(refs.context, lease);
      if (setup.phase === "installing") {
        await command(sandbox, `mkdir -p ${setupRoot}`);
        const status = await command(
          sandbox,
          `if test -f ${setupRoot}/installed.json; then echo installed; elif flock -n /tmp/softbox-install.lock true; then echo idle; else echo building; fi`,
        );
        if (status === "installed") {
          await advance("pairing", "Connecting this machine to your account…");
          return;
        }
        if (status === "idle") {
          const failed = await command(
            sandbox,
            `if test -f ${setupRoot}/failed; then cat ${setupRoot}/attempt; else echo 0; fi`,
          );
          if (failed === String(args.generation))
            throw new Error("Installation failed");
          const packageUrl = await ctx.storage.getUrl(setup.packageId);
          if (
            !packageUrl ||
            !/^https:\/\/[a-z0-9.-]+\/api\/storage\/[a-f0-9-]+$/.test(
              packageUrl,
            ) ||
            !/^[a-f0-9]{64}$/.test(setup.packageHash)
          )
            throw new Error("Runner release unavailable");
          // Fetch the public release archive directly from storage. The SDK's
          // multipart uploader dynamically imports Node packages unavailable in
          // Convex's bundled action runtime. No credentials are in this URL.
          await command(
            sandbox,
            `cd ${setupRoot} && wget -q -O package.tgz '${packageUrl}' && echo '${setup.packageHash}  package.tgz' | sha256sum -c -`,
          );
          await command(
            sandbox,
            `cd ${setupRoot} && tar -xzf package.tgz && printf '%s' '${args.generation}' > attempt && nohup sh bootstrap.sh > install.log 2>&1 < /dev/null &`,
          );
        }
        await advance(
          "installing",
          "Installing Softbox. This can take several minutes…",
        );
        return;
      }
      const cli = `docker exec ${runnerContainer} node /opt/softbox/runner.mjs`;
      if (setup.phase === "pairing") {
        let paired = machineJson(await command(sandbox, `${cli} pair-status`));
        if (!paired) {
          const invitation = machineJson(
            await command(sandbox, `${cli} pair-prepare`),
          );
          await ctx.runMutation(refs.approve, {
            ...lease,
            codeHash: invitation.codeHash,
            fingerprint: invitation.fingerprint,
          });
          const convexUrl = process.env.CONVEX_CLOUD_URL!;
          if (!/^https:\/\/[a-z0-9-]+\.convex\.cloud$/.test(convexUrl))
            throw new Error("Hosted deployment missing");
          await command(sandbox, `${cli} pair-finish ${convexUrl}`);
          paired = machineJson(await command(sandbox, `${cli} pair-status`));
        }
        if (
          paired.workspaceId !== setup.workspaceId ||
          paired.url !== process.env.CONVEX_CLOUD_URL
        )
          throw new Error("Machine owner mismatch");
        await command(sandbox, `docker restart ${runnerContainer}`);
        await advance(
          "checking",
          "Checking runtime and loading your desktop…",
          { machineId: paired.machineId },
        );
        return;
      }
      if (setup.phase === "checking") {
        const { machine } = await ctx.runQuery(refs.context, lease);
        if (
          machine?.connectionStatus === "ready" &&
          machine?.capabilities.appRequests &&
          machine?.capabilities.jobs &&
          machine?.credentialPublicKey
        ) {
          await command(sandbox, `${cli} health`);
          await ctx.runMutation(refs.finish, lease);
        } else
          await advance(
            "checking",
            "Checking runtime and loading your desktop…",
          );
        return;
      }
      throw new Error("Unsupported setup phase");
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "daytona_setup_failed",
          phase: setup.phase,
          kind: error instanceof Error ? error.name : "unknown",
        }),
      );
      // Never return provider exceptions, stdout or credentials to the browser/logs.
      const advice =
        error instanceof Error &&
        /^Total disk limit exceeded/.test(error.message)
          ? "Your Daytona disk limit is reached. Archive unused sandboxes in Daytona, then retry."
          : setup.phase === "creating"
            ? "Check your Daytona key's sandbox/snapshot permissions and available quota, then retry."
            : setup.phase === "package"
              ? "The runner release is unavailable. Retry shortly."
              : "Check your Daytona connection, then retry to continue with the same machine.";
      await ctx.runMutation(refs.finish, {
        ...lease,
        error: `Machine setup could not finish. ${advice}`,
      });
    }
  },
});
