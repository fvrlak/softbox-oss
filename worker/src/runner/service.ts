import { installStarters } from "./starters";
import { durableJson, readUpdateJson, reportedUpdate, updateBlocksWork, updatePath } from "./updateState";
import { quitCodexForUpdate } from "./quitCodexForUpdate";
import { cpus, totalmem } from "node:os";
import { statfs } from "node:fs/promises";
import { harnessAdapter } from "../harnesses/registry";
import { FeatureStore, FeatureConnectionError } from "../features/store";
import { voiceRequestSchema } from "../shared/voice";
import { routeVoiceCommand, VoiceCommandError } from "../hosted/voice";
import { generateAppIcon, IconGenerationError } from "../generateAppIcon";
import { createServer } from "node:http";
import { constants } from "node:fs";
import {
  cp,
  mkdir,
  readFile,
  writeFile,
  open,
  chown,
  readdir,
  rm,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { compactDecrypt, importJWK } from "jose";
import { ConvexHttpClient } from "convex/browser";
import { z } from "zod";
import type { RunnerConfig } from "./config";
import { appPaths, checkedDirectory } from "./config";
import { AppExecutor } from "./executor";
import { buildInContainer, publishLocalCandidate } from "./build";
import { isolatedBackend } from "./backend";
import { docker } from "./docker";
import { machineToken } from "../machines/credential";
import { digest, responseProof } from "../machines/transport";
import { machineRoute } from "../shared/machineRoute";
import { backendRoute } from "../shared/backendRoute";
import { liveManifestSchema } from "../shared/manifest";
import { contentTypeFor } from "../artifacts";
import { BackendLifecycle, MigrationPolicyError } from "../appBackend/lifecycle";
import { CodexAdapter } from "../harnesses/codex";
import { openOpenCodeTerminal } from "../harnesses/transport";
import { CodexTerminalManager } from "../harnesses/codexTerminal";
import { NativePreviews } from "./nativePreviews";
import { createAppReadAccess } from "./appReadAccess";
import { captureRoot } from "./capturedSource";
import { TerminalSocketServer } from "./terminalSocket";
import { terminalOpenSchema } from "../shared/codexTerminal";
import { CredentialStore } from "../harnesses/store";
import {
  CredentialEnrollment,
  machineEncryptionKey,
} from "../harnesses/enrollment";
import { privateJson, readPrivate } from "../harnesses/store";
import { ConvexRuntimeClient } from "../convex";
import { LiveAppBundler } from "../build";
import type { WorkerConfig } from "../config";
import { processJobById } from "../jobs";
import { generateOpaqueAppId, normalizeAppSlug } from "../appIdentity";
import { acquireRuntimeLock } from "../hosted/runtimeLock";
import { ensureAppTooling } from "../appAgents";

const requestEnvelope = z
  .object({
    id: z.string(),
    machineId: z.string(),
    workspaceId: z.string(),
    nonce: z.string().length(64),
    proof: z.string().length(64),
    expiresAt: z.number(),
    path: z.string(),
    method: z.string(),
    bodyHash: z.string().length(64),
    body: z.string().max(12000),
  })
  .strict();

export async function serveRunner(config: RunnerConfig) {
  const lock = await acquireRuntimeLock(
    `softbox-runner-${digest(config.root).slice(0, 24)}`,
  );
  // Only this installation's transient execution is reconciled. Persistent app
  // services have a different label and are never replaced on runner startup.
  const orphanIds = (
    await docker([
      "ps",
      "-aq",
      "--filter",
      `label=ai.softbox.transient-root=${config.root}`,
    ])
  )
    .split(/\s+/)
    .filter(Boolean);
  if (orphanIds.length) await docker(["rm", "-f", ...orphanIds]);
  await rm(join(config.root, "metadata", "app-read-views"), { recursive: true, force: true });
  for (const harnessId of ["codex", "claude-code", "opencode"])
    for (const name of ["setup", "execution"])
      await rm(
        join(config.root, `credentials/harnesses/${harnessId}`, `${name}.lock`),
        {
          recursive: true,
          force: true,
        },
      );
  process.env.CONVEX_URL = config.convexUrl;
  process.env.SOFTBOX_MACHINE_CREDENTIAL_FILE = join(
    config.root,
    "credentials/machine.json",
  );
  process.env.SOFTBOX_WORKSPACE_ROOT = config.root;
  const client = config.convexUrl
    ? new ConvexHttpClient(config.convexUrl, {
        logger: false,
        fetch: (url, init) =>
          fetch(url, { ...init, signal: AbortSignal.timeout(10000) }),
      })
    : null;
  const auth = () => ({
    _runtimeToken: machineToken(config.convexUrl),
    _protocolVersion: 1,
  });
  const call = (
    name: string,
    args: object = {},
    mutation = false,
  ): Promise<any> => {
    if (!client) throw new Error("Pair this machine first");
    return mutation
      ? client.mutation(name as any, { ...args, ...auth() })
      : client.query(name as any, { ...args, ...auth() });
  };
  const workerConfig = {
    convexUrl: config.convexUrl!,
    projectRoot: "/opt/softbox",
    publicDevelopmentUrl: "/artifacts",
    agentCommand: "codex",
    artifactStorageLabel: "machine storage",
  } as WorkerConfig;
  const runtime = client ? new ConvexRuntimeClient(workerConfig) : null;
  const bundler = new LiveAppBundler(workerConfig);
  const executor = new AppExecutor(config);
  const harness = new CodexAdapter(config);
  const harnesses = [
    harness,
    harnessAdapter(config, "claude-code"),
    harnessAdapter(config, "opencode"),
  ];
  const features = new FeatureStore(config.root);
  const disk = await statfs(config.root);
  const resources = {
    cpu: cpus().length,
    memoryGiB: totalmem() / 2 ** 30,
    diskGiB: (disk.blocks * disk.bsize) / 2 ** 30,
  };
  const nativePreviews = new NativePreviews(config,
    (appId, source, summary) => call("apps:enqueueNativePreview", { appId, source, summary }, true),
    (appId, captureId) => call("apps:nativeCaptureRetained", { appId, captureId }, false));
  const codexTerminals = new CodexTerminalManager(config, undefined, nativePreviews, undefined,
    async appId => createAppReadAccess(config, await runtime!.listApps(), appId));
  const openCodePreviews = new NativePreviews(config,
    (appId, source, summary) => call("apps:enqueueNativePreview", { appId, source, summary }, true),
    (appId, captureId) => call("apps:nativeCaptureRetained", { appId, captureId }, false), "opencode");
  const openCodeTerminals = new CodexTerminalManager(config, openOpenCodeTerminal, openCodePreviews, undefined,
    async appId => createAppReadAccess(config, await runtime!.listApps(), appId), "opencode");
  const terminals = {
    get size() { return codexTerminals.size + openCodeTerminals.size; },
    has: (appId: string) => codexTerminals.has(appId) || openCodeTerminals.has(appId),
    editingApps: () => [...new Set([...codexTerminals.editingApps(), ...openCodeTerminals.editingApps()])],
    closeSessions: async () => { await Promise.all([codexTerminals.closeSessions(), openCodeTerminals.closeSessions()]); },
    close: async () => { await Promise.all([codexTerminals.close(), openCodeTerminals.close()]); },
  };
  const codexStatus = async () => {
    if (!codexTerminals.size) return harness.status();
    const state = await new CredentialStore(config.root).state();
    return {
      harness: "codex" as const, revision: state.revision, method: state.method,
      authenticated: !!state.method,
      models: connections.filter((c) => c.harness === "codex" && c.connectionRevision === state.revision).map((c) => c.model),
    };
  };
  const enrollment = new CredentialEnrollment(config, harness, {
    beforeChange: (consumer) => consumer === "opencode" ? openCodeTerminals.closeSessions() : codexTerminals.closeSessions(),
    status: codexStatus,
    nativeStatus: async () => {
      if (!openCodeTerminals.size) return harnesses[2].status();
      const state = await new CredentialStore(config.root, "opencode").state();
      return { harness: "opencode" as const, ...state, authenticated: !!state.method,
        models: connections.filter(c => c.harness === "opencode" && c.connectionRevision === state.revision).map(c => c.model) };
    },
  });
  const terminalSockets = new TerminalSocketServer(codexTerminals,
    // Existing sessions keep their verified lifetime during brief heartbeat
    // outages. The credential fence still closes revoked/expired sessions.
    () => !stopping && (ready || codexTerminals.size > 0));
  const openCodeSockets = new TerminalSocketServer(openCodeTerminals,
    () => !stopping && (ready || openCodeTerminals.size > 0), "opencode");
  const key = await machineEncryptionKey(config.root);
  const backends = new Map<string, BackendLifecycle>();
  const backend = (appId: string) => {
    let value = backends.get(appId);
    if (!value) {
      value = new BackendLifecycle({
        dataRoot: join(appPaths(config, appId).volumes, "backend"),
        artifactRoot: join(appPaths(config, appId).artifacts, "backend"),
        workspaceId: "machine",
        launch: isolatedBackend(config),
        registry: {
          resolve: (appId, versionId) =>
            call("apps:getBackendVersion", { appId, versionId }),
          activate: (appId, versionId, expectedActiveId, mode) =>
            call(
              "apps:activateVersion",
              { appId, versionId, expectedActiveId, mode },
              true,
            ),
        },
      });
      backends.set(appId, value);
    }
    return value;
  };
  const uploader = {
    uploadArtifacts: async (artifacts: import("../build").ArtifactFile[]) => {
      const artifact = artifacts.find((a) =>
        /\/v[0-9]+\/manifest\.json$/.test(a.key),
      );
      if (!artifact) throw new Error("Missing manifest");
      const manifest = liveManifestSchema.parse(
        JSON.parse(Buffer.from(artifact.body).toString("utf8")),
      );
      await publishLocalCandidate(config, manifest.appId, {
        manifest,
        artifacts,
        stateJson: manifest.stateJson,
        buildLog: "",
      });
      return {
        uploaded: artifacts.map((a) => ({
          key: a.key,
          bytes: a.body.length,
          contentType: a.contentType,
          action: "uploaded" as const,
        })),
        skipped: [],
      };
    },
  };
  let ready = false,
    busy = false,
    checkingConnection = false,
    stopping = false,
    heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
  let activeRequests = 0;
  let connectionsChecked = false;
  const updating = () => updateBlocksWork(config.root);
  let connections: import("../shared/machineProtocol").HarnessConnection[] = [];
  const capabilities = {
    codexSessionControl: true,
    opencodeTerminal: true,
    runnerUpdates: false,
    jobs: true,
    appRequests: true,
    metrics: false,
    lifecycle: ["restart-runner"],
  };
  const heartbeat = async () => {
    try {
      if (!client) throw new Error("Unpaired");
      const saved = JSON.parse(
        await readPrivate(process.env.SOFTBOX_MACHINE_CREDENTIAL_FILE!),
      );
      if (
        saved.url !== config.convexUrl ||
        saved.workspaceId !== config.workspaceId ||
        saved.protocolVersion !== 1
      )
        throw new Error("Machine scope mismatch");
      checkingConnection = true;
      try {
        if (!updating()) await enrollment.poll(client, saved.token);
        // A newly started candidate/rollback must advertise its real connections
        // before health passes. Existing runners skip native setup while draining.
        if ((!updating() || !connectionsChecked) && !busy && !enrollment.busy) {
          // Enrollment owns the native execution lock until its encrypted reply
          // is complete. A heartbeat must not race it (or a newly claimed edit).
          const previous = connections;
          connections = previous.filter((c) => (codexTerminals.size > 0 && c.harness === "codex") || (openCodeTerminals.size > 0 && c.harness === "opencode"));
          for (const adapter of harnesses) {
            if ((adapter.id === "codex" && codexTerminals.size > 0) || (adapter.id === "opencode" && openCodeTerminals.size > 0)) continue;
            try {
              const status = await adapter.status();
              connections.push(
                ...status.models.slice(0, 200).map((model) => ({
                  harness: adapter.id,
                  model,
                  connectionRevision: status.revision,
                  ready: status.authenticated,
                })),
              );
            } catch {
              /* An unavailable harness does not disable other connections. */
            }
          }
          connectionsChecked = true;
        }
      } finally {
        checkingConnection = false;
      }
      const controller = readUpdateJson<{ at: number }>(updatePath(config.root, "health"));
      capabilities.runnerUpdates = !!controller && Date.now() - controller.at < 90_000;
      if (controller) {
        const desired = await client.query("runnerUpdates:desired" as any, { token: saved.token });
        if (desired) await durableJson(updatePath(config.root, "request"), desired);
      }
      await client.mutation("machines:heartbeat" as any, {
        token: saved.token,
        machineId: saved.machineId,
        workspaceId: saved.workspaceId,
        protocolVersion: 1,
        runnerVersion: config.runnerVersion,
        capabilities,
        resources,
        features: await features.connected(),
        connections,
        status: busy || enrollment.busy || terminals.size > 0 ? "busy" : "ready",
        update: reportedUpdate(config.root),
      });
      ready = true;
    } catch {
      ready = false;
      console.error(
        "Machine offline: authentication or heartbeat unavailable.",
      );
    }
    if (!stopping) heartbeatTimer = setTimeout(() => void heartbeat(), 20_000);
  };
  const creationRoot = join(config.root, "metadata/creations");
  await mkdir(creationRoot, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(creationRoot)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(entry)) continue;
    const path = join(creationRoot, entry);
    const operation = JSON.parse(await readPrivate(path));
    if (operation.pending)
      await privateJson(path, {
        ...operation,
        pending: false,
        ok: false,
        error:
          "Runner restarted during creation. Source is retained; retry with the same name.",
      });
  }
  const create = async (raw: unknown) => {
    const status = z
      .object({
        operationId: z.string().uuid(),
        includeIcon: z.boolean().optional(),
      })
      .strict()
      .safeParse(raw);
    if (status.success)
      return JSON.parse(
        await readPrivate(
          join(creationRoot, `${status.data.operationId}.json`),
        ),
      );
    const input = z
      .object({
        name: z.string().trim().min(1).max(100),
        slug: z.string().max(80).optional(),
        description: z.string().max(4000).optional(),
        iconDescription: z.string().max(4000).optional(),
      })
      .strict()
      .parse(raw);
    if (busy || stopping || updating()) throw new Error("Wait for the current operation");
    const slug = normalizeAppSlug(input.slug || input.name);
    if (!slug) throw new Error("Choose a name using letters or numbers");
    busy = true;
    try {
      const slugPath = join(
        creationRoot,
        `${createHash("sha256").update(slug).digest("hex")}.json`,
      );
      let appId: string;
      try {
        appId = JSON.parse(await readPrivate(slugPath)).appId;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        appId = generateOpaqueAppId([]);
        await privateJson(slugPath, { appId });
      }
      const operationId = randomUUID();
      const statusPath = join(creationRoot, `${operationId}.json`);
      const pending = { ok: true, pending: true, operationId, appId };
      await privateJson(statusPath, pending);
      void (async () => {
        if (!(await runtime!.getAppConfig(appId))) {
          const root = appPaths(config, appId).workspaces;
          // The per-slug coordinator record owns this identity. Retries never overwrite source.
          await mkdir(root, { recursive: true });
          await checkedDirectory(root);
          await cp("/opt/softbox/starter", root, {
            recursive: true,
            force: false,
            errorOnExist: false,
          });
          const configPath = join(root, "softbox.config.json");
          await writeFile(
            configPath,
            JSON.stringify({
              appId,
              slug,
              name: input.name,
              runtime: "react-vite",
              icon: "src/assets/desktop-icon.svg",
              backend: {
                contractVersion: 1,
                entry: "server/backend.ts",
                migrations: "migrations",
              },
            }),
            { flag: "wx" },
          ).catch((e) => {
            if (e.code !== "EEXIST") throw e;
          });
          if (input.iconDescription?.trim())
            await generateAppIcon({
              appRoot: root,
              name: input.name,
              brief: input.iconDescription,
              apiKey: () => features.key("images"),
            });
          await ensureAppTooling({
            projectRoot: "/opt/softbox",
            appRoot: root,
            appName: input.name,
          });
          const own = async (path: string) => {
            await chown(path, 1000, 1000);
            for (const entry of await readdir(path, { withFileTypes: true })) {
              const child = join(path, entry.name);
              if (entry.isDirectory()) await own(child);
              else if (!entry.isSymbolicLink()) await chown(child, 1000, 1000);
            }
          };
          await own(root);
          await executor.run(
            appId,
            ["node", "/opt/softbox/build.mjs", "install"],
            { network: "registry" },
          );
          let result;
          const initialManifest = join(
            appPaths(config, appId).artifacts,
            "frontend/v1/manifest.json",
          );
          try {
            result = {
              manifest: liveManifestSchema.parse(
                JSON.parse(await readFile(initialManifest, "utf8")),
              ),
              buildLog: "Initial starter",
              stateJson: "{}",
            };
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
            result = await buildInContainer(appId, 1, root, "/artifacts");
            await publishLocalCandidate(config, appId, result);
          }
          if (result.manifest.backend)
            await backend(appId).initialize(
              appId,
              result.manifest.backend.digest,
            );
          await runtime!.seedApp({
            appId,
            slug,
            name: input.name,
            manifestUrl: `/artifacts/apps/${appId}/v1/manifest.json`,
            stateJson: result.manifest.stateJson,
            buildLog: result.buildLog,
            files: [],
            iconAssetPath: result.manifest.iconUrl,
            backendDigest: result.manifest.backend?.digest,
          });
        }
        await privateJson(statusPath, { ...pending, pending: false });
      })()
        .catch(async (error) => {
          await privateJson(statusPath, {
            ...pending,
            pending: false,
            ok: false,
            error:
              error instanceof FeatureConnectionError ||
              error instanceof IconGenerationError
                ? error.message
                : "Creation interrupted. Source is retained; retry with the same name.",
          });
        })
        .finally(() => {
          busy = false;
        })
        .catch(() => {
          console.error(
            "Creation status could not be persisted. Check machine storage.",
          );
        });
      return pending;
    } catch (error) {
      busy = false;
      throw error;
    }
  };
  let starterTask: Promise<void> | undefined;
  let starterError = "";
  let startersComplete = false;
  const starters = (raw: unknown) => {
    const { retry = false } = z.object({ retry: z.boolean().optional() }).strict().parse(raw);
    if (retry && !starterTask) starterError = "";
    if (starterError) return { ok: false, pending: false, error: starterError };
    if (startersComplete) return { ok: true, pending: false };
    if (!ready || stopping || updating()) throw new Error("Machine unavailable");
    if (!starterTask && !busy && !checkingConnection && !enrollment.busy) {
      busy = true;
      starterTask = installStarters({
        config,
        reserve: () => client!.mutation("starters:reserve" as any, { token: machineToken(config.convexUrl) }),
        initialize: (appId, digest) => backend(appId).initialize(appId, digest),
        seed: (input) => runtime!.seedApp(input),
      }).then(() => { startersComplete = true; }).catch(() => {
        starterError = "Starter installation interrupted. Check machine storage and connection, then retry startup. Existing apps and data are preserved. If you changed machines during setup, reconnect the original machine.";
      }).finally(() => { busy = false; starterTask = undefined; });
    }
    return { ok: true, pending: true };
  };
  // Durable claims own execution. The portable runner needs no second queue:
  // one coordinator, one active edit, transactional claims and explicit recovery.
  let jobTask: Promise<unknown> | undefined;
  const poll = async () => {
    if (
      !ready ||
      busy ||
      checkingConnection ||
      enrollment.busy ||
      stopping ||
      updating() ||
      !runtime
    )
      return;
    busy = true;
    try {
      await call("apps:reconcileInterruptedJobs", {}, true);
      if (updating()) return;
      if (await nativePreviews.flush()) console.error("Some native previews await admission; captured source retained for retry.");
      const next = await runtime.getNextPendingJob(terminals.editingApps());
      // Captured builds never touch a live native workspace. Other harnesses may
      // edit another app, but cannot edit an app whose native session is live.
      if (next && !updating() && (next.nativeSource || !terminals.has(next.appId))) {
        await processJobById(
          workerConfig,
          runtime,
          bundler,
          uploader,
          next._id,
        );
        const finished = next.nativeSource ? await runtime.getJob(next._id) : null;
        if (finished?.status === "completed" && next.nativeSource)
          await rm(dirname(captureRoot(config, next.appId, next.nativeSource.captureId)), { recursive: true, force: true });
      }
    } catch {
      console.error(
        "Job interrupted or machine unavailable; no edit was replayed.",
      );
    } finally {
      busy = false;
    }
  };
  const pollTimer = setInterval(() => {
    if (!busy) jobTask = poll();
  }, 1500);
  const server = createServer(async (req, res) => {
    const hostedRequest = req.url === "/__softbox/request";
    if (hostedRequest) activeRequests++;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    let proof: string | undefined;
    const reply = (
      status: number,
      body: Buffer | string,
      contentType = "application/json",
    ) => {
      const bytes = Buffer.from(body);
      res.writeHead(status, {
        "Content-Type": contentType,
        ...(proof
          ? {
              "x-softbox-proof": responseProof(
                proof,
                status,
                contentType,
                req.method === "HEAD" ? Buffer.alloc(0) : bytes,
              ),
            }
          : {}),
      });
      res.end(req.method === "HEAD" ? undefined : bytes);
    };
    try {
      let path = req.url ?? "",
        method = req.method ?? "";
      // Local health probe uses the installed gateway capability; hosted traffic
      // uses per-request encrypted grants and never receives the machine bearer.
      if (["/health", "/healthz", "/__softbox/update/authorize"].includes(path) && req.headers.authorization) {
        const { authorized } = await import("./egress");
        const token = (
          await readPrivate(join(config.root, "credentials/gateway-token"))
        ).trim();
        if (!token || !authorized(req.headers.authorization, `Bearer ${token}`))
          throw new Error("Denied");
        if (path === "/__softbox/update/authorize") {
          if (method !== "POST" || !client || !updating() || busy || checkingConnection || enrollment.busy || activeRequests || terminals.size)
            return reply(409, '{"accepted":false}');
          let body = "";
          for await (const chunk of req) { body += chunk; if (body.length > 256) throw new Error("Too large"); }
          const { revision } = z.object({ revision: z.number().int().positive() }).strict().parse(JSON.parse(body));
          await client.mutation("runnerUpdates:beginActivation" as any, { token: machineToken(config.convexUrl), revision });
          return reply(200, '{"accepted":true}');
        }
      } else {
        if (!client) throw new Error("Unpaired");
        if (
          path !== "/__softbox/request" ||
          method !== "POST" ||
          req.headers["content-type"] !== "application/jose"
        )
          throw new Error("Denied");
        let encrypted = "";
        for await (const chunk of req) {
          encrypted += chunk;
          if (encrypted.length > 24000) throw new Error("Too large");
        }
        const opened = await compactDecrypt(
          encrypted,
          await importJWK(key.privateKey, "RSA-OAEP-256"),
          {
            keyManagementAlgorithms: ["RSA-OAEP-256"],
            contentEncryptionAlgorithms: ["A256GCM"],
          },
        );
        if (opened.protectedHeader.typ !== "softbox-credential+json")
          throw new Error("Denied");
        const envelope = requestEnvelope.parse(
          JSON.parse(new TextDecoder().decode(opened.plaintext)),
        );
        path = envelope.path;
        method = envelope.method;
        const route = machineRoute(path, method);
        const body = envelope.body;
        if (
          envelope.expiresAt <= Date.now() ||
          Buffer.byteLength(body) > 12000 ||
          envelope.bodyHash !== digest(body)
        )
          throw new Error("Denied");
        const identity = await client.mutation(
          "machineRouting:consume" as any,
          {
            token: machineToken(config.convexUrl),
            id: envelope.id,
            nonce: envelope.nonce,
            path,
            method,
            bodyHash: digest(body),
          },
        );
        if (
          identity.machineId !== envelope.machineId ||
          identity.workspaceId !== envelope.workspaceId ||
          identity.workspaceId !== config.workspaceId
        )
          throw new Error("Denied");
        proof = envelope.proof;
        if (updating() && !["/health", "/healthz"].includes(path) && !["codex-terminal", "quit-codex-for-update"].includes(route.kind))
          return reply(503, '{"error":"Runner update in progress. Retry after the runner reconnects."}');
        if (route.kind === "quit-codex-for-update")
          return reply(200, JSON.stringify(await quitCodexForUpdate(config.root, JSON.parse(body), () => terminals.closeSessions())));
        if (route.kind === "starters")
          return reply(200, JSON.stringify(starters(JSON.parse(body))));
        if (route.kind === "codex-terminal") {
          const input = terminalOpenSchema.extend({ origin: z.string().max(500) }).parse(JSON.parse(body));
          const manager = route.harness === "opencode" ? openCodeTerminals : codexTerminals;
          const sockets = route.harness === "opencode" ? openCodeSockets : terminalSockets;
          const other = route.harness === "opencode" ? codexTerminals : openCodeTerminals;
          if (other.has(route.appId)) return reply(409, JSON.stringify({ error: `This app already has a ${route.harness === "opencode" ? "Codex" : "OpenCode"} terminal. Switch back and use /quit before opening another harness.` }));
          const existingOnly = !ready || busy || checkingConnection || enrollment.busy || updating();
          if (existingOnly && !manager.current(route.appId, input.connectionRevision)) return reply(409, '{"error":"Wait for active work and connection setup to finish."}');
          // Draining permits the existing view to reconnect so its owner can
          // finish or /quit. It never starts another native process.
          return reply(200, JSON.stringify(await sockets.issue(route.appId, input.connectionRevision, input.size, input.origin, existingOnly)));
        }
        if (route.kind === "restart-runner") {
          if (
            !ready ||
            busy ||
            checkingConnection ||
            enrollment.busy ||
            terminals.size > 0 ||
            stopping
          )
            return reply(
              409,
              '{"error":"Wait for active work and connection setup to finish."}',
            );
          stopping = true;
          reply(200, '{"accepted":true}');
          // The installation's Docker restart policy restarts this coordinator.
          // Persistent app/service volumes are never touched.
          setTimeout(() => process.kill(process.pid, "SIGTERM"), 250);
          return;
        }
        if (route.kind === "feature") {
          if (!ready)
            return reply(
              503,
              '{"error":"Machine offline. Reconnect it to use feature connections."}',
            );
          if (path === "/api/voice/command") {
            const input = voiceRequestSchema.parse(JSON.parse(body));
            const apps = await runtime!.listApps();
            const result = await routeVoiceCommand(
              {
                transcript: input.transcript,
                focusedAppId: input.focusedAppId,
                apps,
              },
              await features.key("voice"),
            );
            return reply(200, JSON.stringify(result));
          }
          const result = await fetch("https://api.github.com/user", {
            headers: {
              Authorization: `Bearer ${await features.key("github")}`,
              Accept: "application/vnd.github+json",
              "User-Agent": "Softbox",
            },
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          });
          if (!result.ok) {
            await result.body?.cancel();
            return reply(
              409,
              '{"error":"Reconnect GitHub or check account access."}',
            );
          }
          const account = (await result.json()) as { login: string };
          return reply(200, JSON.stringify({ login: account.login }));
        }
        if (route.kind === "create") {
          if (!ready) return reply(503, '{"error":"Machine offline"}');
          return reply(200, JSON.stringify(await create(JSON.parse(body))));
        }
        if (route.kind === "backend") {
          const target = backendRoute(path)!;
          const result =
            target.action === "promote"
              ? (await backend(target.appId).promote(
                  target.appId,
                  target.versionId,
                  JSON.parse(body || "{}").mode === "manual"
                    ? "manual"
                    : "automatic",
                ),
                { status: 200, body: '{"ok":true}' })
              : await backend(target.appId).request(
                  target.appId,
                  target.versionId,
                  target.mode,
                  method,
                  target.path,
                  body || undefined,
                );
          return reply(result.status, result.body);
        }
        if (route.kind === "artifact") {
          const directory = join(
            appPaths(config, route.appId).artifacts,
            "frontend",
            route.relative.split("/")[0],
          );
          await checkedDirectory(directory);
          const file = await open(
            join(directory, route.relative.split("/")[1]),
            constants.O_RDONLY | constants.O_NOFOLLOW,
          );
          try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > 4_000_000)
              throw new Error("Invalid artifact");
            return reply(
              200,
              await file.readFile(),
              contentTypeFor(route.relative),
            );
          } finally {
            await file.close();
          }
        }
      }
      if (path === "/__softbox/apps/unwrapped")
        return reply(200, '{"ok":true,"apps":[]}');
      reply(
        ready ? 200 : 503,
        JSON.stringify({
          ready,
          paired: Boolean(client),
          runnerVersion: config.runnerVersion,
          protocolVersion: 1,
          provider: config.provider,
          capabilities,
          resources,
          features: await features.connected(),
          busy: busy || terminals.size > 0,
          drained: updating() && !busy && !checkingConnection && !enrollment.busy && activeRequests === 0 && terminals.size === 0,
        }),
      );
    } catch (error) {
      if (
        proof &&
        (error instanceof FeatureConnectionError ||
          error instanceof VoiceCommandError ||
          error instanceof MigrationPolicyError)
      )
        return reply(409, JSON.stringify({ error: error.message }));
      reply(
        proof ? 409 : 403,
        '{"error":"Machine request unavailable. Check access, connection, or recovery state."}',
      );
    } finally {
      if (hostedRequest) activeRequests--;
    }
  });
  server.requestTimeout = 20_000;
  server.headersTimeout = 10_000;
  terminalSockets.attach(server);
  openCodeSockets.attach(server);
  server.on("upgrade", (req, socket) => {
    if (!["/__softbox/codex-terminal/socket", "/__softbox/opencode-terminal/socket"].includes(req.url ?? ""))
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  });
  await heartbeat();
  server.listen(4173, "0.0.0.0");
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
      stopping = true;
      clearInterval(pollTimer);
      clearTimeout(heartbeatTimer);
      server.close();
      terminalSockets.close();
      openCodeSockets.close();
      void (async () => {
        await terminals.close();
        await jobTask;
        await starterTask;
        await Promise.all([...backends.values()].map((b) => b.close()));
        await bundler.dispose();
        lock.close();
        process.exit(0);
      })();
    });
}
