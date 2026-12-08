// Trusted entrypoint inside the app's isolated container. Secrets never enter
// Docker argv/config, app source, build containers or the hosted coordinator.
import { spawn } from "node:child_process";
import { readFile, mkdir, writeFile, rm, symlink } from "node:fs/promises";
const harness = process.argv[2];
const auth = JSON.parse(await readFile("/native/native-auth.json", "utf8"));
let raw = "";
for await (const chunk of process.stdin) {
  raw += chunk;
  if (raw.length > 200_000) throw new Error("Input limit");
}
const input = JSON.parse(raw);
const env: NodeJS.ProcessEnv = {
  PATH: "/opt/softbox/node_modules/.bin:/usr/local/bin:/usr/bin:/bin",
  HOME: "/native",
  CI: "1",
  HTTPS_PROXY: process.env.HTTPS_PROXY,
  HTTP_PROXY: process.env.HTTP_PROXY,
  XDG_DATA_HOME: "/native/.local/share",
  XDG_CONFIG_HOME: "/native/.config",
  XDG_CACHE_HOME: "/native/.cache",
};
let args: string[], executable: string;
if (harness === "claude-code") {
  env.ANTHROPIC_API_KEY = auth.apiKey;
  env.CLAUDE_CONFIG_DIR = "/native/.claude";
  env.DISABLE_AUTOUPDATER = "1";
  env.CLAUDE_CODE_MAX_RETRIES = "2";
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  executable = "/opt/softbox/node_modules/.bin/claude";
  args = [
    "--bare",
    "-p",
    "--verbose",
    "--output-format",
    "stream-json",
    "--model",
    input.model,
    "--dangerously-skip-permissions",
    ...(input.session ? ["--resume", input.session] : []),
  ];
} else if (harness === "opencode") {
  await mkdir("/native/.local/share/opencode", {
    recursive: true,
    mode: 0o700,
  });
  await writeFile(
    "/native/opencode-auth.json",
    JSON.stringify({ [auth.provider]: { type: "api", key: auth.apiKey } }),
    { mode: 0o600 },
  );
  // Keep secret bytes at the mount root. The coordinator can unlink this file
  // without traversing any harness-writable nested directories on the host.
  await rm("/native/.local/share/opencode/auth.json", { force: true });
  await symlink(
    "/native/opencode-auth.json",
    "/native/.local/share/opencode/auth.json",
  );
  env.OPENCODE_DISABLE_AUTOUPDATE = "true";
  env.OPENCODE_DISABLE_MODELS_FETCH = "true";
  env.OPENCODE_DISABLE_LSP_DOWNLOAD = "true";
  env.OPENCODE_DISABLE_EXTERNAL_SKILLS = "true";
  env.OPENCODE_DISABLE_PROJECT_CONFIG = "true";
  env.OPENCODE_DISABLE_DEFAULT_PLUGINS = "true";
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    enabled_providers: [auth.provider],
    model: input.model,
    small_model: input.model,
    autoupdate: false,
    share: "disabled",
    permission: "allow",
  });
  executable = "/opt/softbox/node_modules/.bin/opencode";
  args =
    input.operation === "models"
      ? ["models", auth.provider]
      : [
          "run",
          "--pure",
          "--auto",
          "--format",
          "json",
          "--model",
          input.model,
          ...(input.session ? ["--session", input.session] : []),
        ];
} else throw new Error("Unsupported harness");
const child = spawn(executable, args, {
  env,
  stdio: ["pipe", "inherit", "inherit"],
});
child.stdin.on("error", () => {});
child.stdin.end(input.operation === "run" ? input.prompt : "");
child.once("error", () => {
  process.exitCode = 1;
});
child.once("close", (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => child.kill(signal));
