import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, chmod, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { CodexRpc } from "../hosted/rpc";
import {
  appPaths,
  checkedDirectory,
  type RunnerConfig,
} from "../runner/config";
import {
  docker,
  isolationFlags,
  mount,
  resizeContainerTty,
} from "../runner/docker";
import { terminalSizeSchema, type TerminalSize, type NativeTurn } from "../shared/codexTerminal";
import { nativeEvents } from "../runner/nativeEvents";
import { APP_READ_INSTRUCTIONS, type AppReadAccess } from "../runner/appReadAccess";
import { terminalAttachmentDirectory } from "../runner/terminalAttachments";
// This is trusted launcher configuration, never app-provided network policy.
export const CODEX_VERSION = "0.164.0";
export const CODEX_BINARY = "/opt/softbox/node_modules/.bin/codex";
export const CODEX_TERMINAL_ARGS = [
  "--no-daemon",
  "-c",
  'cli_auth_credentials_store="file"',
  // Native permissions come from the persistent per-app config. Startup flags
  // would override it and reset the user's selection on every CLI restart.
];
export async function openHarnessProcess(
  config: RunnerConfig,
  home: string,
  appId?: string,
  native?: {
    harness: "claude-code" | "opencode";
    provider: "opencode" | "anthropic";
  },
  terminal?: TerminalSize,
  onTurnComplete?: (event: NativeTurn) => Promise<void>,
  authFile?: string,
  readAccess?: AppReadAccess,
) {
  if (terminal) {
    terminalSizeSchema.parse(terminal);
    if ((native && native.harness !== "opencode") || !appId) throw new Error("Native terminal requires an app");
  }
  await checkedDirectory(home);
  const name = `softbox-harness-${randomBytes(12).toString("hex")}`;
  const network = `${name}-net`,
    proxy = `${name}-proxy`;
  const root = join(config.root, "metadata", "egress");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(root, "harness-"));
  await chmod(dir, 0o755);
  let child: ChildProcessWithoutNullStreams | undefined;
  let closing: Promise<void> | undefined;
  let closeEvents: (() => Promise<void>) | undefined;
  const close = () =>
    (closing ??= (async () => {
      await closeEvents?.();
      child?.kill("SIGTERM");
      await docker(["rm", "-f", name]).catch(() => {});
      await docker(["rm", "-f", proxy]).catch(() => {});
      await docker(["network", "rm", network]).catch(() => {});
      await readAccess?.close();
      await rm(dir, { recursive: true, force: true });
    })());
  try {
    if (terminal && onTurnComplete) closeEvents = await nativeEvents(dir, name, onTurnComplete);
    const token = randomBytes(32).toString("hex");
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({
        token,
        hosts: native
          ? native.provider === "anthropic"
            ? ["api.anthropic.com"]
            : ["opencode.ai", ...(terminal ? config.registryHosts : [])]
          : [
              "api.openai.com",
              "auth.openai.com",
              "chatgpt.com",
              "ab.chatgpt.com",
              ...(appId ? config.registryHosts : []),
            ],
      }),
      { mode: 0o444 },
    );
    await docker([
      "network",
      "create",
      "--internal",
      "--opt",
      "com.docker.network.bridge.gateway_mode_ipv4=isolated",
      network,
    ]);
    await docker([
      "create",
      "--name",
      proxy,
      "--label",
      `ai.softbox.transient-root=${config.root}`,
      ...isolationFlags,
      ...mount(dir, "/proxy", true),
      config.toolchainImage,
      "node",
      "/opt/softbox/egress.mjs",
    ]);
    await docker(["network", "connect", network, proxy]);
    await docker(["start", proxy]);
    const address = JSON.parse(await docker(["inspect", proxy]))[0]
      .NetworkSettings.Networks[network].IPAddress;
    const proxyUrl = `http://job:${token}@${address}:3128`;
    const workspace = appId
      ? mount(
          await checkedDirectory(appPaths(config, appId).workspaces),
          "/workspace",
        )
      : [];
    const containerArgs = [
      terminal ? "create" : "run",
      "--interactive",
      ...(terminal ? ["--tty"] : []),
      "--name",
      name,
      "--network",
      network,
      "--dns",
      "127.0.0.1",
      "--label",
      `ai.softbox.transient-root=${config.root}`,
      // Bun's embedded OpenTUI library is extracted to /tmp and dlopen needs
      // executable mappings. Keep this exception inside the OpenCode TUI's
      // bounded scratch mount. Give the TUI and its install/build subprocesses
      // 2 GiB together; other harnesses and build containers keep their limits.
      ...(terminal && native?.harness === "opencode"
        ? isolationFlags.map((flag, index) => {
            if (["--memory", "--memory-swap"].includes(isolationFlags[index - 1])) return "2g";
            return flag.startsWith("/tmp:") ? `${flag},exec` : flag;
          })
        : isolationFlags),
      ...(terminal
        ? [
            "--env",
            "CI=",
            "--env",
            "TERM=xterm-256color",
            "--env",
            "COLORTERM=truecolor",
          ]
        : []),
      ...mount(home, native ? "/native" : "/codex"),
      ...(terminal && authFile ? mount(authFile, native ? "/native-connection.json" : "/codex/auth.json", !!native) : []),
      ...(terminal && onTurnComplete ? mount(dir, "/softbox-events", true) : []),
      ...workspace,
      ...(terminal ? mount(await terminalAttachmentDirectory(config.root, appId!), "/softbox/attachments", true) : []),
      ...(readAccess ? [
        ...mount(await checkedDirectory(readAccess.root), "/apps", true),
        ...readAccess.sources.flatMap(({ source, target }) => mount(source, target, true)),
      ] : []),
      "--env",
      "CODEX_HOME=/codex",
      "--env",
      `HTTPS_PROXY=${proxyUrl}`,
      "--env",
      `HTTP_PROXY=${proxyUrl}`,
      ...((!native || terminal) && appId
        ? [
            "--env",
            `https_proxy=${proxyUrl}`,
            "--env",
            `http_proxy=${proxyUrl}`,
            "--env",
            `npm_config_https_proxy=${proxyUrl}`,
            "--env",
            `npm_config_proxy=${proxyUrl}`,
          ]
        : []),
      "--workdir",
      appId ? "/workspace" : "/tmp",
      config.toolchainImage,
      ...(terminal
        ? [
            "/bin/sh",
            "-c",
            'stty cols "$1" rows "$2" || exit; shift 2; exec "$@"',
            "softbox-codex-terminal",
            String(terminal.cols),
            String(terminal.rows),
            ...(native ? ["node", "/opt/softbox/opencode-terminal.mjs"] : [CODEX_BINARY, ...CODEX_TERMINAL_ARGS]),
            ...(!native && readAccess ? ["-c", `developer_instructions=${JSON.stringify(APP_READ_INSTRUCTIONS)}`] : []),
            ...(!native && onTurnComplete ? [
              "--enable", "hooks", "-c",
              'hooks.Stop=[{hooks=[{type="command",command="node /opt/softbox/native-hook.mjs",timeout=50,statusMessage="Capturing Softbox preview"}]}]',
            ] : []),
          ]
        : native
          ? ["node", "/opt/softbox/native-harness.mjs", native.harness]
          : [
              CODEX_BINARY,
              "-c",
              'cli_auth_credentials_store="file"',
              "app-server",
            ]),
    ];
    if (terminal) await docker(containerArgs);
    child = spawn(
      "docker",
      [
        "--host=unix:///var/run/docker.sock",
        ...(terminal
          ? ["start", "--attach", "--interactive", name]
          : containerArgs),
      ],
      {
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp" },
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    child.stdin.on("error", () => {});
    await new Promise<void>((resolve, reject) => {
      child!.once("spawn", resolve);
      child!.once("error", reject);
    });
    return {
      child,
      close,
      resize: (size: TerminalSize) => resizeContainerTty(name, size),
    };
  } catch (e) {
    await close();
    throw e;
  }
}

export async function openCodexTerminal(
  config: RunnerConfig,
  home: string,
  appId: string,
  size: TerminalSize,
  onTurnComplete?: (event: NativeTurn) => Promise<void>,
  authFile?: string,
  readAccess?: AppReadAccess,
) {
  return openHarnessProcess(config, home, appId, undefined, size, onTurnComplete, authFile, readAccess);
}

export async function openCodex(
  config: RunnerConfig,
  home: string,
  appId?: string,
) {
  const transport = await openHarnessProcess(config, home, appId);
  const rpc = new CodexRpc(transport.child);
  try {
    await rpc.initialize();
    return {
      rpc,
      close: async () => {
        rpc.close();
        await transport.close();
      },
    };
  } catch (error) {
    await transport.close();
    throw error;
  }
}

export async function openOpenCodeTerminal(
  config: RunnerConfig, home: string, appId: string, size: TerminalSize,
  onTurnComplete?: (event: NativeTurn) => Promise<void>, authFile?: string,
  readAccess?: AppReadAccess,
) {
  if (!authFile || !onTurnComplete) throw new Error("OpenCode terminal integration unavailable");
  return openHarnessProcess(config, home, appId, { harness: "opencode", provider: "opencode" }, size, onTurnComplete, authFile, readAccess);
}
