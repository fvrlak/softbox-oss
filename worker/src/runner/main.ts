import { randomBytes } from "node:crypto";
import {
  MachineClient,
  newMachineToken,
  secretVerifier,
} from "../machines/client";
import { privateJson, readPrivate } from "../harnesses/store";
import { harnessAdapter } from "../harnesses/registry";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readRunnerConfig } from "./config";
import { docker } from "./docker";
import { AppExecutor } from "./executor";
import { buildInContainer, publishLocalCandidate } from "./build";

import { CodexAdapter } from "../harnesses/codex";
import { machineEncryptionKey } from "../harnesses/enrollment";
const config = await readRunnerConfig();
const harness = new CodexAdapter(config);
const [operation = "serve", appId, ...args] = process.argv.slice(2);
const executor = new AppExecutor(config);
if (operation === "health") {
  const token = (
    await readFile(join(config.root, "credentials/gateway-token"), "utf8")
  ).trim();
  const response = await fetch("http://127.0.0.1:4173/health", {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) process.exitCode = 1;
} else if (operation === "pair-status") {
  const existing = await readPrivate(
    join(config.root, "credentials/machine.json"),
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const identity = existing ? JSON.parse(existing) : null;
  console.log(
    JSON.stringify(
      identity
        ? {
            machineId: identity.machineId,
            workspaceId: identity.workspaceId,
            url: identity.url,
          }
        : null,
    ),
  );
} else if (operation === "pair-prepare") {
  const { fingerprint } = await machineEncryptionKey(config.root);
  const old = await readPrivate(join(config.root, "credentials/pairing.json"))
    .then(JSON.parse)
    .catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
  const code =
    old && Date.now() - old.createdAt < 540000
      ? old.code
      : randomBytes(32).toString("hex");
  if (code !== old?.code)
    await privateJson(join(config.root, "credentials/pairing.json"), {
      code,
      createdAt: Date.now(),
    });
  console.log(JSON.stringify({ codeHash: secretVerifier(code), fingerprint }));
} else if (operation === "pair-finish") {
  const url = new URL(appId);
  if (
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".convex.cloud") ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error("Use your hosted Convex deployment URL");
  const old = await readFile(
    join(config.root, "credentials/machine.json"),
    "utf8",
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (old)
    throw new Error(
      "This installation is already paired. Disconnect explicitly before replacing its identity.",
    );
  const pending = JSON.parse(
    await readPrivate(join(config.root, "credentials/pairing.json")),
  );
  if (Date.now() - pending.createdAt > 600000)
    throw new Error("Pairing expired");
  const { fingerprint } = await machineEncryptionKey(config.root);
  const identity = await MachineClient.redeem(
    url.origin,
    pending.code,
    newMachineToken(),
    fingerprint,
    config.runnerVersion,
  );
  await privateJson(join(config.root, "credentials/machine.json"), {
    ...identity,
    url: url.origin,
  });
  await privateJson(
    process.env.SOFTBOX_RUNNER_CONFIG || "/etc/softbox/runner.json",
    { ...config, convexUrl: url.origin, workspaceId: identity.workspaceId },
  );
  console.log("Paired. Restart this runner container to connect.");
} else if (operation === "harness-status") {
  if (!["codex", "claude-code", "opencode"].includes(appId))
    throw new Error("Unknown harness");
  console.log(
    JSON.stringify(
      await harnessAdapter(
        config,
        appId as "codex" | "claude-code" | "opencode",
      ).status(),
    ),
  );
} else if (operation === "credential-key") {
  const { publicKey, fingerprint } = await machineEncryptionKey(config.root);
  console.log(JSON.stringify({ publicKey, fingerprint }));
} else if (operation === "codex-status") {
  console.log(JSON.stringify(await harness.status()));
} else if (operation === "codex-login") {
  if (appId !== "chatgpt")
    throw new Error(
      "Use encrypted setup for API keys; terminal login supports chatgpt only.",
    );
  console.log(
    JSON.stringify(
      await harness.login("chatgpt", undefined, (code) =>
        console.log(JSON.stringify(code)),
      ),
    ),
  );
} else if (operation === "codex-disconnect") {
  await harness.disconnect();
  console.log("Disconnected");
} else if (operation === "codex-terminal") {
  const { runNativeTerminal } = await import("./terminal");
  await runNativeTerminal(config, appId, Number(args[0]));
} else if (operation === "codex-run") {
  // Prompt comes from stdin, never shell interpolation. This is an operator entrypoint.
  let prompt = "";
  for await (const chunk of process.stdin) {
    prompt += chunk;
    if (prompt.length > 100000) throw new Error("Prompt too large");
  }
  console.log(
    JSON.stringify(
      await harness.run({
        appId,
        model: args[0],
        connectionRevision: Number(args[1]),
        prompt,
        onProgress: (message) => console.error(message),
      }),
    ),
  );
} else if (operation === "run" || operation === "run-registry") {
  // Trusted operator CLI only; this interface is never exposed over HTTP.
  console.log(
    await executor.run(
      appId,
      args,
      operation === "run-registry" ? { network: "registry" } : {},
    ),
  );
} else if (operation === "create-workspace") {
  await executor.createWorkspace(appId);
} else if (operation === "install-dependencies") {
  await executor.run(appId, ["node", "/opt/softbox/build.mjs", "install"], {
    network: "registry",
  });
} else if (operation === "build") {
  const result = await buildInContainer(
    appId,
    Number(args[0]),
    join(config.root, "workspaces", appId),
    "/artifacts",
  );
  await publishLocalCandidate(config, appId, result);
  // Only explicit builds emit candidate artifacts; no promotion on runner startup.
  console.log(
    JSON.stringify(result, (_key, value) =>
      value instanceof Uint8Array
        ? Buffer.from(value).toString("base64")
        : value,
    ),
  );
} else if (operation === "service") {
  console.log(await executor.provisionService(appId, args[0]));
} else if (operation === "serve") {
  const release = JSON.parse(await readFile("/opt/softbox/release.json", "utf8"));
  if (release.version !== config.runnerVersion || release.protocol !== 1 || release.metadataFormat !== 1)
    throw new Error("Installed runner bytes do not match the selected compatible release.");
  const info = JSON.parse(await docker(["info", "--format", "{{json .}}"]));
  if (
    Number(info.ServerVersion.split(".")[0]) < 28 ||
    info.CgroupVersion !== "2" ||
    !info.SecurityOptions.some((v: string) => v.includes("seccomp"))
  )
    throw new Error("Docker 28+, cgroup v2 and seccomp are required");
  const { serveRunner } = await import("./service");
  await serveRunner(config);
} else throw new Error("Unsupported runner operation");
