import { spawn } from "node:child_process";
import { request } from "node:http";
import { terminalSizeSchema, type TerminalSize } from "../shared/codexTerminal";

// The Docker daemon owns the PTY. The coordinator never needs a host PTY or
// native addon, and resizing does not inject a shell command into Codex.
export async function resizeContainerTty(name: string, size: TerminalSize) {
  const { cols, rows } = terminalSizeSchema.parse(size);
  if (!/^softbox-harness-[a-f0-9]{24}$/.test(name))
    throw new Error("Invalid terminal container");
  await new Promise<void>((resolve, reject) => {
    const req = request(
      {
        socketPath: "/var/run/docker.sock",
        method: "POST",
        path: `/containers/${name}/resize?h=${rows}&w=${cols}`,
        timeout: 10_000,
      },
      (res) => {
        res.resume();
        res.once("end", () => {
          if (res.statusCode === 200) resolve();
          else reject(new Error("Terminal resize failed"));
        });
        res.once("error", reject);
      },
    );
    req.once("timeout", () =>
      req.destroy(new Error("Terminal resize timed out")),
    );
    req.once("error", reject);
    req.end();
  });
}

// Ignore inherited DOCKER_HOST, contexts, AI keys and backend credentials.
export async function docker(
  args: string[],
  options: { input?: string; timeout?: number; limit?: number } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "docker",
      ["--host=unix:///var/run/docker.sock", ...args],
      {
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp" },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const output: Buffer[] = [];
    let bytes = 0;
    let failure: Error | undefined;
    const timer = setTimeout(() => {
      failure = new Error("Container operation timed out");
      child.kill("SIGKILL");
    }, options.timeout ?? 60_000);
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data: Buffer) => {
        bytes += data.length;
        if (bytes > (options.limit ?? 1_000_000)) {
          failure = new Error("Container output limit exceeded");
          child.kill("SIGKILL");
        } else if (stream === child.stdout) output.push(data);
      });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      // Container output may contain app secrets. Never include it in errors/logs.
      if (failure || code !== 0)
        reject(failure ?? new Error(`Container operation failed (${code})`));
      else resolve(Buffer.concat(output).toString("utf8").trim());
    });
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
  });
}
export const isolationFlags = [
  "--read-only",
  "--user",
  "1000:1000",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges:true",
  "--pids-limit",
  "128",
  "--memory",
  "1g",
  "--memory-swap",
  "1g",
  "--cpus",
  "1",
  "--ulimit",
  "nofile=1024:1024",
  "--tmpfs",
  "/tmp:rw,nosuid,nodev,size=268435456,uid=1000,gid=1000",
  "--env",
  "HOME=/tmp",
  "--env",
  "CI=1",
];
export function mount(source: string, target: string, readonly = false) {
  if (/[\r\n,]/.test(source)) throw new Error("Invalid mount path");
  return [
    "--mount",
    `type=bind,source=${source},target=${target}${readonly ? ",readonly" : ""}`,
  ];
}
