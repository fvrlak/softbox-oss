import { OPERATIONAL_LIMITS } from "../worker/src/shared/operationalLimits.js";
import { ConvexError } from "convex/values";
import { randomBytes } from "node:crypto";
import { VpsMachineAdapter } from "../worker/src/machines/vps.js";
import {
  digest,
  publicHttps,
  verifyResponse,
} from "../worker/src/machines/transport.js";
import {
  keyFingerprint,
  sealCredential,
} from "../worker/src/shared/credentialEnvelope.js";
import { machineRoute } from "../worker/src/shared/machineRoute.js";
import { terminalOpenSchema, quitCodexForUpdateSchema } from "../worker/src/shared/codexTerminal.js";
import { DaytonaMachineAdapter } from "../worker/src/machines/daytona.js";
import {
  backendRoute,
  removeMachineRewriteParameter,
} from "../worker/src/shared/backendRoute.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ConvexHttpClient } from "convex/browser";
import {
  authenticate,
  authConfig,
  beginLogin,
  finishLogin,
  sessionCookie,
  setCookie,
} from "../worker/src/hosted/workosSession.js";
import { encryptSecret, decryptSecret } from "../worker/src/hosted/secrets.js";
import { vpsLogin, vpsEndpoint, VpsInputError } from "../worker/src/machines/vpsInput.js";
import {
  validateDaytonaKey,
  validateKeyInput,
  ConnectionValidationError,
} from "../worker/src/hosted/connectionProviders.js";

async function body(req: IncomingMessage & { body?: unknown }) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw new Error("Expected JSON.");
  if (req.body !== undefined) {
    const raw =
      typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > OPERATIONAL_LIMITS.requestBytes) throw new Error("Request too large.");
    return JSON.parse(raw);
  }
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > OPERATIONAL_LIMITS.requestBytes) throw new Error("Request too large.");
  }
  return JSON.parse(raw);
}
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  const json = (status: number, value: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  let operation = "authenticate";
  try {
    const config = authConfig();
    const url = new URL(req.url ?? "/", config.origin);
    const path = url.pathname;
    if (!["GET", "POST", "DELETE", "HEAD"].includes(req.method ?? ""))
      return json(405, { error: "Method not allowed." });
    if (
      req.method !== "GET" &&
      req.method !== "HEAD" &&
      req.headers.origin !== config.origin
    )
      return json(403, { error: "Invalid request origin." });
    if (req.method === "GET" && path === "/auth/login") {
      if (req.headers.host !== new URL(config.origin).host) {
        res.writeHead(302, { Location: `${config.origin}/auth/login` }).end();
        return;
      }
      return await beginLogin(res);
    }
    if (req.method === "GET" && path === "/auth/callback")
      return await finishLogin(req, res, url);
    const auth = await authenticate(req, res);
    if (!auth) return json(401, { error: "Sign in to Softbox." });
    if (path === "/auth/logout" && req.method === "POST") {
      const logout = await auth.session.getLogoutUrl({
        returnTo: config.origin,
      });
      setCookie(res, sessionCookie, "", 0);
      return json(200, { url: logout });
    }
    const convex = new ConvexHttpClient(process.env.CONVEX_URL!);
    convex.setAuth(auth.accessToken);
    if (path === "/api/session" && req.method === "GET")
      return json(200, {
        accessToken: auth.accessToken,
        user: { id: auth.user.id, email: auth.user.email },
      });
    if (path === "/api/usage" && req.method === "GET")
      return json(200, await convex.query("operations:usage" as any, {}));
    if (path === "/api/connections" && req.method === "GET")
      return json(200, await convex.query("connections:status" as any, {}));
    await convex.mutation("operations:admit" as any, {
      serverToken: process.env.SOFTBOX_CONNECTION_TOKEN,
      metrics: path === "/__softbox/performance",
    });
    if (path === "/api/connections/vps" && req.method === "POST") {
      operation = "vps_setup";
      const login = vpsLogin(await body(req));
      const encryptedSecret = encryptSecret(JSON.stringify(login), process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!, {
        environment: config.environment, ownerId: auth.user.id, provider: "vps-setup",
      });
      await convex.mutation("vpsSetup:request" as any, {
        token: process.env.SOFTBOX_CONNECTION_TOKEN, host: login.host, port: login.port, username: login.username,
        endpoint: vpsEndpoint(login.host), installation: randomBytes(16).toString("hex"), encryptedSecret,
      });
      return json(200, { accepted: true });
    }
    if (
      path === "/api/connections" &&
      (req.method === "POST" || req.method === "DELETE")
    ) {
      const input = await body(req);
      if (input.provider !== "daytona")
        return json(400, { error: "Unknown provider." });
      if (req.method === "DELETE") {
        await convex.mutation("connections:disconnect" as any, {
          provider: input.provider,
        });
        return json(200, { ok: true });
      }
      operation = "validate_connection_input";
      const key = validateKeyInput(input.key);
      {
        operation = "read_workspace_connection";
        const { sandboxId } = await convex.query(
          "connections:infrastructureTarget" as any,
          { token: process.env.SOFTBOX_CONNECTION_TOKEN },
        );
        operation = "validate_daytona_connection";
        await validateDaytonaKey(key, sandboxId);
      }
      operation = "encrypt_connection";
      const encryptedSecret = encryptSecret(
        key,
        process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!,
        {
          environment: config.environment,
          ownerId: auth.user.id,
          provider: input.provider,
        },
      );
      operation = "save_connection";
      await convex.mutation("connections:save" as any, {
        token: process.env.SOFTBOX_CONNECTION_TOKEN,
        provider: input.provider,
        encryptedSecret,
      });
      return json(200, { ok: true });
    }
    if (
      path.startsWith("/api/codex-desktop/") ||
      path === "/api/connections/mode"
    )
      return json(410, {
        error: "Use the machine-local Codex connection in Settings.",
      });
    const performance = path === "/__softbox/performance";
    if (performance && req.method !== "GET")
      return json(405, { error: "Method not allowed." });
    const appRoute = backendRoute(path);
    removeMachineRewriteParameter(url);
    if (
      appRoute &&
      (url.search ||
        !["GET", "POST"].includes(req.method ?? "") ||
        (appRoute.action === "promote" && req.method !== "POST"))
    )
      return json(400, { error: "Invalid app request." });
    const proxyPath =
      Boolean(appRoute) ||
      path === "/healthz" ||
      path === "/api/voice/command" ||
      path === "/api/features/github" ||
      path === "/__softbox/restart-runner" ||
      path === "/__softbox/quit-codex-for-update" ||
      path === "/__softbox/system" ||
      performance ||
      path === "/__softbox/create-app" ||
      path === "/__softbox/install-starters" ||
      path === "/__softbox/apps/unwrapped" ||
      path.startsWith("/artifacts/");
    const terminal = /^\/__softbox\/apps\/[a-z][a-z0-9_-]{0,63}\/(?:codex|opencode)-terminal$/.test(path);
    if (!proxyPath && !terminal) return json(404, { error: "Not found." });
    const { workspace, machine, encryptedSecret } = await convex.query(
      "connections:serverConnection" as any,
      { provider: "daytona", token: process.env.SOFTBOX_CONNECTION_TOKEN },
    );
    const quitForUpdate = path === "/__softbox/quit-codex-for-update";
    let quitRevision: number | undefined;
    if (quitForUpdate) {
      if (req.method !== "POST" || url.search) return json(400, { error: "Invalid update request." });
      quitRevision = quitCodexForUpdateSchema.parse(await body(req)).revision;
      const update = await convex.query("runnerUpdates:status" as any, { machineId: machine._id });
      if (update.status.state !== "updating" ||
          !update.status.message?.startsWith("Waiting for active work to finish") ||
          update.status.revision !== quitRevision || update.request?.revision !== quitRevision ||
          update.request.choice === "later")
        return json(409, { error: "The update is no longer waiting for active work. Refresh its status." });
    }
    if (performance && machine.provider === "vps")
      return json(501, {
        error: "Live performance metrics are not supported on VPS machines.",
      });
    let adapter;
    if (machine.provider === "daytona") {
      if (!encryptedSecret)
        return json(409, { error: "Connect Daytona infrastructure first." });
      const key = decryptSecret(
        encryptedSecret,
        process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!,
        {
          environment: config.environment,
          ownerId: auth.user.id,
          provider: "daytona",
        },
      );
      adapter = await DaytonaMachineAdapter.connect(
        key,
        machine.providerRef,
        performance || quitForUpdate ? 4000 : undefined,
      );
      if (adapter.state !== "started")
        return json(503, {
          error: "Machine is offline. Start it from Power, then retry.",
        });
    } else adapter = new VpsMachineAdapter(machine.endpoint);
    if (quitForUpdate && !machine.capabilities?.codexSessionControl && adapter instanceof DaytonaMachineAdapter) {
      operation = "machine_request";
      return json(200, await adapter.forceQuitCodexForUpdate(machine._id, machine.workspaceId, quitRevision!));
    }
    if (quitForUpdate && !machine.capabilities?.codexSessionControl)
      return json(409, { error: "This runner needs its chats closed manually for this update. Future updates support force quit." });
    if (performance) {
      operation = "performance";
      const [metrics, activity] = await Promise.allSettled([
        adapter.metrics(),
        convex.query("system:status" as any, {}),
      ]);
      if (metrics.status !== "fulfilled")
        return json(503, {
          error: "Live metrics are temporarily unavailable. Please try again.",
        });
      return json(200, {
        sample: metrics.value,
        jobs: activity.status === "fulfilled" ? activity.value.jobs : null,
        jobsTruncated:
          activity.status === "fulfilled" ? activity.value.truncated : false,
      });
    }
    machineRoute(path, req.method ?? "GET");
    const input = quitForUpdate ? JSON.stringify({ revision: quitRevision }) : terminal
      ? JSON.stringify({ ...terminalOpenSchema.parse(await body(req)), origin: config.origin })
      : req.method === "POST" ? JSON.stringify(await body(req)) : undefined;
    const terminalHarness = path.endsWith("/opencode-terminal") ? "opencode" : "codex";
    if (terminalHarness === "opencode" && terminal && !machine.capabilities?.opencodeTerminal)
      return json(409, { error: "Update your machine runner in Settings to use the OpenCode terminal." });
    if (terminal && (workspace.execution?.harness !== terminalHarness || workspace.execution.connectionRevision !== JSON.parse(input!).connectionRevision))
      return json(409, { error: "Select your current harness connection in Settings → Harnesses." });
    const nonce = randomBytes(32).toString("hex");
    const proof = randomBytes(32).toString("hex");
    const grant = await convex.mutation("machineRouting:issue" as any, {
      serverToken: process.env.SOFTBOX_CONNECTION_TOKEN,
      nonceHash: digest(nonce),
      bodyHash: digest(input ?? ""),
      path,
      method: req.method,
    });
    if (grant.machineId !== machine._id)
      throw new Error("Machine changed during routing");
    const publicKey = JSON.parse(grant.publicKey);
    if ((await keyFingerprint(publicKey)) !== grant.fingerprint)
      throw new Error("Machine key mismatch");
    const envelope = await sealCredential(publicKey, {
      id: grant.id,
      machineId: grant.machineId,
      workspaceId: grant.workspaceId,
      expiresAt: grant.expiresAt,
      nonce,
      proof,
      path,
      method: req.method,
      bodyHash: digest(input ?? ""),
      body: input ?? "",
    });
    const route = await adapter.route({
      path: "/__softbox/request",
      method: "POST",
    });
    operation = "machine_request";
    const response = await publicHttps(
      route.url,
      {
        ...route.headers,
        "Content-Type": "application/jose",
      },
      "POST",
      envelope,
    ).catch(async error => {
      try { await convex.mutation("machineRouting:settle" as any, {
        serverToken: process.env.SOFTBOX_CONNECTION_TOKEN, id: grant.id,
        bytes: OPERATIONAL_LIMITS.responseBytes + OPERATIONAL_LIMITS.requestBytes, failed: true,
      }); } catch { console.error(JSON.stringify({ event: "softbox_traffic_settlement_failed" })); }
      throw error;
    });
    verifyResponse(proof, response);
    try {
      // The terminal lease reserves the complete traffic allowance. Its direct
      // stream is bounded to that allowance on the runner, with no HTTP refund.
      if (!terminal) {
        await convex.mutation("machineRouting:settle" as any, {
          serverToken: process.env.SOFTBOX_CONNECTION_TOKEN, id: grant.id,
          bytes: response.body.byteLength + Buffer.byteLength(input ?? ""), failed: response.status >= 400,
        });
      }
    } catch {
      console.error(JSON.stringify({ event: "softbox_traffic_settlement_failed" }));
    }
    if (terminal && response.status === 200)
      return json(200, { ...JSON.parse(response.body.toString()), url: await adapter.terminalUrl(terminalHarness) });
    res.writeHead(response.status, {
      "Content-Type": response.contentType,
      // App HTML/SVG must never execute with the desktop origin when navigated to directly.
      "Content-Security-Policy": "sandbox; default-src 'none'",
    });
    res.end(req.method === "HEAD" ? undefined : response.body);
  } catch (error) {
    if (error instanceof ConvexError && error.data && typeof error.data === "object" && "code" in error.data && error.data.code === "WORKSPACE_LIMIT") {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((Number(error.data.retryAt) - Date.now()) / 1000))));
      return json(429, { error: "Workspace limit reached. Retry after the budget resets." });
    }
    // Provider/SDK errors can embed request headers, keys or signed URLs.
    console.error(
      JSON.stringify({
        event: "softbox_request_failed",
        operation,
        kind:
          error instanceof ConnectionValidationError ? "validation" : "server",
      }),
    );
    if (error instanceof ConnectionValidationError || error instanceof VpsInputError)
      return json(400, { error: error.message });
    json(operation === "machine_request" ? 503 : 400, {
      error:
        "The request could not be completed. Check your connection and workspace access.",
    });
  }
}
