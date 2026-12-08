import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isAbsolute, relative, sep } from "node:path";
import { assertSeparateDataRoot, type DatabaseBinding } from "./paths";
import { assertBackendRuntime } from "./database";

export interface BackendLaunch {
  binding: DatabaseBinding;
  sourceRoot: string;
  modulePath: string;
  migrationsDirectory: string;
  initialize?: boolean;
  validateOnly?: boolean;
}

export async function startBackend(config: BackendLaunch) {
  if (process.env.SOFTBOX_RUNNER_CONFIG) throw new Error("Portable app services must use the isolated service launcher");
  assertBackendRuntime();
  if (!isAbsolute(config.modulePath) || !isAbsolute(config.migrationsDirectory))
    throw new Error("Backend artifact paths must be absolute");
  if (!isAbsolute(config.sourceRoot))
    throw new Error("Source root must be absolute");
  assertSeparateDataRoot(config.binding.dataRoot, [config.sourceRoot]);
  for (const path of [config.modulePath, config.migrationsDirectory]) {
    const rel = relative(config.sourceRoot, path);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      throw new Error("Backend artifacts must be inside the source root");
  }
  const token = randomBytes(32).toString("hex");
  const child = fork(
    fileURLToPath(new URL("./child.ts", import.meta.url)),
    [],
    {
      execPath: process.execPath,
      execArgv: ["--import", import.meta.resolve("tsx")],
      env: { NODE_ENV: "development" },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()),
  );
  async function close() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 7000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Backend startup timed out")),
        10_000,
      );
      const cleanup = () => {
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("exit", onExit);
        child.off("error", onError);
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const onExit = () =>
        onError(new Error("Backend exited before readiness"));
      const onMessage = (message: unknown) => {
        const result = message as {
          type: string;
          url: string;
          message: string;
        };
        if (result.type === "ready") {
          cleanup();
          resolve(result.url);
        }
        if (result.type === "failed") onError(new Error(result.message));
      };
      child.on("message", onMessage);
      child.once("exit", onExit);
      child.once("error", onError);
      child.send({ ...config, token });
    });
    return { url, token, close, exited, request: undefined as typeof fetch | undefined };
  } catch (error) {
    await close();
    throw error;
  }
}
