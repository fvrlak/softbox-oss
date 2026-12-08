import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { watch } from "node:fs";
import {
  mkdir,
  readFile,
  writeFile,
  unlink,
  symlink,
  realpath,
} from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:net";
import { parse } from "dotenv";
import { developmentEnvironment } from "../worker/src/localDevelopment";
import {
  ensureLocalMinioBucket,
  loadLocalMinioConfig,
} from "../worker/src/localMinio";

const root = resolve(import.meta.dirname, "..");
process.chdir(root);
const directory = resolve(root, ".softbox/dev");
const lock = resolve(directory, "launcher.pid");
const children = new Set<ChildProcess>();
const watchers: ReturnType<typeof watch>[] = [];
let stopping = false;
let ownsLock = false;
let startedServices = false;
let env: NodeJS.ProcessEnv;
const compose = [
  "compose",
  "--project-name",
  "softbox-dev",
  "--file",
  "dev/compose.yml",
  "--env-file",
  ".softbox/dev/storage.env",
];

function launch(command: string, args: string[], cwd = root) {
  const child = spawn(command, args, { cwd, env, stdio: "inherit" });
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}

function finished(child: ChildProcess): Promise<void> {
  return new Promise((done, reject) => {
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? done()
        : reject(new Error(`Command exited with status ${code}.`)),
    );
  });
}

async function run(command: string, args: string[], cwd = root) {
  if (stopping) throw new Error("Development startup stopped.");
  await finished(launch(command, args, cwd));
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const watcher of watchers) watcher.close();
  console.log("[dev] Stopping; active worker jobs will finish first.");
  await Promise.all(
    [...children].map(
      (child) =>
        new Promise<void>((done) => {
          if (child.exitCode !== null || child.signalCode !== null)
            return done();
          child.once("exit", () => done());
          child.kill("SIGTERM");
        }),
    ),
  );
  if (startedServices) {
    await finished(launch("docker", [...compose, "stop"])).catch(() => {
      console.error("[dev] Could not stop containers; run pnpm dev:stop.");
    });
  }
  if (ownsLock) await unlink(lock).catch(() => {});
  process.exit(code);
}

function supervise(
  command: string,
  args: string[],
  paths: string[] = [],
  cwd = root,
) {
  let child: ChildProcess;
  let restarting = false;
  let timer: ReturnType<typeof setTimeout>;
  const start = () => {
    child = launch(command, args, cwd);
    child.once("error", (error) => {
      console.error(`[dev] ${error.message}`);
      void stop(1);
    });
    child.once("exit", () => {
      if (stopping) return;
      if (restarting) {
        restarting = false;
        start();
      } else {
        console.error(`[dev] ${args.at(-1)} exited unexpectedly.`);
        void stop(1);
      }
    });
  };
  start();
  for (const path of paths) {
    watchers.push(
      watch(resolve(root, path), { recursive: true }, (_event, filename) => {
        if (filename && !/\.(ts|tsx|js|json)$/.test(filename)) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (stopping || restarting) return;
          restarting = true;
          console.log(
            `[dev] Reloading ${args.at(-1)} after current work finishes.`,
          );
          child.kill("SIGTERM");
        }, 200);
      }),
    );
  }
}

async function requireFreePort(port: number) {
  await new Promise<void>((done, reject) => {
    const server = createServer();
    server.once("error", () =>
      reject(
        new Error(
          `Port ${port} is already in use. Stop the other local server first.`,
        ),
      ),
    );
    server.listen(port, "127.0.0.1", () => server.close(() => done()));
  });
}

async function main() {
  if (Number(process.versions.node.split(".")[0]) < 24)
    throw new Error("Use Node 24 or newer.");
  const mode = process.argv[2];
  if (mode && !["--stop", "--seed"].includes(mode))
    throw new Error("Use pnpm dev, pnpm dev:seed, or pnpm dev:stop.");
  env = developmentEnvironment(root);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const storageFile = resolve(directory, "storage.env");
  try {
    await writeFile(
      storageFile,
      `MINIO_ACCESS_KEY_ID=softbox-dev\nMINIO_SECRET_ACCESS_KEY=${randomBytes(32).toString("hex")}\n`,
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  Object.assign(env, parse(await readFile(storageFile, "utf8")));
  if (mode === "--seed") {
    await run(process.execPath, [
      "--import",
      "tsx",
      "worker/src/seed.ts",
      "--all",
    ]);
    return;
  }
  let previousPid: number | undefined;
  try {
    previousPid = Number(await readFile(lock, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let running = false;
  if (previousPid && Number.isInteger(previousPid) && previousPid > 1) {
    try {
      process.kill(previousPid, 0);
      running = true;
    } catch {
      /* stale PID */
    }
  }
  if (mode === "--stop") {
    if (running) {
      // Check the command before signalling a PID that may have been reused.
      const command = await readFile(`/proc/${previousPid}/cmdline`, "utf8");
      if (!command.includes("scripts/dev.ts"))
        throw new Error(
          "Development PID belongs to another process; inspect .softbox/dev/launcher.pid.",
        );
      process.kill(previousPid!, "SIGTERM");
      console.log("[dev] Shutdown requested; active jobs will finish first.");
    } else {
      await run("docker", [...compose, "stop"]);
    }
    return;
  }
  if (running)
    throw new Error(
      "Local development is already running. Use pnpm dev:stop first.",
    );
  if (previousPid !== undefined) await unlink(lock);
  await writeFile(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  ownsLock = true;
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => void stop());
  await Promise.all([requireFreePort(4173), requireFreePort(4174)]);
  console.log("[dev] Starting local Redis and MinIO...");
  startedServices = true;
  await run("docker", [
    ...compose,
    "up",
    "--detach",
    "--wait",
    "--wait-timeout",
    "90",
  ]);
  const storage = loadLocalMinioConfig(env);
  if (!storage) throw new Error("Development storage is not configured.");
  await ensureLocalMinioBucket(storage);
  console.log("[dev] Syncing the development Convex backend...");
  // Convex CLI may rewrite .env.local even with --env-file. Give it an isolated
  // working directory while symlinking the actual source so its watcher stays live.
  const backend = resolve(directory, "backend");
  await mkdir(backend, { recursive: true });
  for (const name of [
    "convex",
    "node_modules",
    "worker",
    "tsconfig.base.json",
  ]) {
    const link = resolve(backend, name);
    try {
      await symlink(resolve(root, name), link);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "EEXIST" ||
        (await realpath(link)) !== (await realpath(resolve(root, name)))
      )
        throw error;
    }
  }
  const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  await writeFile(
    resolve(backend, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      dependencies: pkg.dependencies,
    }),
  );
  await writeFile(
    resolve(backend, "convex.json"),
    JSON.stringify({ functions: "convex" }),
  );
  const convexArgs = [
    resolve(root, "node_modules/convex/bin/main.js"),
    "dev",
    "--env-file",
    resolve(root, ".env.development.local"),
    "--codegen",
    "disable",
  ];
  await run(process.execPath, [...convexArgs, "--once"], backend);
  supervise(process.execPath, convexArgs, [], backend);
  supervise(
    process.execPath,
    ["--import", "tsx", "worker/src/index.ts"],
    ["worker/src"],
  );
  supervise(
    process.execPath,
    ["--import", "tsx", "worker/src/localGateway.ts"],
    ["worker/src/hosted", "worker/src/localGateway.ts"],
  );
  supervise(process.execPath, [
    "node_modules/vite/bin/vite.js",
    "--config",
    "shell/vite.config.ts",
  ]);
  console.log("[dev] Open http://127.0.0.1:4173 — edits reload automatically.");
}

main().catch((error) => {
  console.error(
    `[dev] ${error instanceof Error ? error.message : "Startup failed."}`,
  );
  void stop(1);
});
