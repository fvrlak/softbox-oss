// Trusted launcher for the real OpenCode TUI, inside the isolated app PTY.
import { availableParallelism } from "node:os";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { openCodeResumeArgs } from "./openCodeResume";
import { APP_READ_INSTRUCTIONS } from "./appReadAccess";
const auth = JSON.parse(await readFile("/native-connection.json", "utf8"));
if (auth.provider !== "opencode" || typeof auth.apiKey !== "string")
  throw new Error("OpenCode authentication unavailable");
await mkdir("/native/.local/share/opencode", { recursive: true, mode: 0o700 });
await writeFile("/native/opencode-auth.json", JSON.stringify({ opencode: { type: "api", key: auth.apiKey } }), { mode: 0o600 });
await rm("/native/.local/share/opencode/auth.json", { force: true });
await symlink("/native/opencode-auth.json", "/native/.local/share/opencode/auth.json");
const child = spawn("/opt/softbox/node_modules/.bin/opencode", openCodeResumeArgs("/native/.local/share/opencode/opencode.db", "/workspace"), {
  stdio: "inherit",
  env: {
    PATH: process.env.PATH, HOME: "/native", TERM: "xterm-256color", COLORTERM: "truecolor",
    HTTPS_PROXY: process.env.HTTPS_PROXY, HTTP_PROXY: process.env.HTTP_PROXY,
    // Bun otherwise serializes even a Unix-socket request as an absolute proxy
    // URL (http://localhost/turn), which the completion-hook router rejects.
    NO_PROXY: "localhost,127.0.0.1,::1", no_proxy: "localhost,127.0.0.1,::1",
    https_proxy: process.env.HTTPS_PROXY, http_proxy: process.env.HTTP_PROXY,
    npm_config_https_proxy: process.env.HTTPS_PROXY, npm_config_proxy: process.env.HTTP_PROXY,
    // pnpm 10 treats PNPM_WORKERS as idle CPUs, not a worker count. The
    // container can see the host's CPU count despite its CPU quota.
    PNPM_WORKERS: String(availableParallelism()),
    npm_config_child_concurrency: "1", npm_config_network_concurrency: "4",
    XDG_DATA_HOME: "/native/.local/share", XDG_CONFIG_HOME: "/native/.config", XDG_CACHE_HOME: "/native/.cache",
    OPENCODE_DISABLE_AUTOUPDATE: "true", OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_DISABLE_LSP_DOWNLOAD: "true", OPENCODE_DISABLE_EXTERNAL_SKILLS: "true",
    OPENCODE_DISABLE_PROJECT_CONFIG: "true", OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      enabled_providers: ["opencode"], autoupdate: false, share: "disabled",
      plugin: ["file:///opt/softbox/opencode-plugin.mjs"],
      instructions: [],
    }),
    SOFTBOX_APP_READ_INSTRUCTIONS: APP_READ_INSTRUCTIONS,
    SOFTBOX_NATIVE_EVENTS_SOCKET: "/softbox-events/turn.sock",
  },
});
child.once("error", () => { process.exitCode = 1; });
child.once("close", code => { process.exitCode = code ?? 1; });
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => child.kill(signal));
