// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openCodexTerminal,
  openHarnessProcess,
  CODEX_TERMINAL_ARGS,
} from "../../src/harnesses/transport";
import { APP_READ_INSTRUCTIONS } from "../../src/runner/appReadAccess";

const mocks = vi.hoisted(() => ({
  docker: vi.fn(),
  spawn: vi.fn(),
  resize: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  chown: vi.fn(async () => {}),
}));
vi.mock("../../src/runner/docker", async (original) => ({
  ...(await original<typeof import("../../src/runner/docker")>()),
  docker: mocks.docker,
  resizeContainerTty: mocks.resize,
}));
const roots: string[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.docker.mockImplementation(async (args) =>
    args[0] === "inspect"
      ? JSON.stringify([
          {
            NetworkSettings: {
              Networks: {
                [args[1].replace(/-proxy$/, "-net")]: {
                  IPAddress: "192.0.2.1",
                },
              },
            },
          },
        ])
      : "",
  );
  mocks.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    setTimeout(() => child.emit("spawn"), 0);
    return child;
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "codex-pty-launcher-"));
  roots.push(root);
  const home = join(root, "credentials", "home");
  await mkdir(home, { recursive: true });
  await mkdir(join(root, "workspaces", "app"), { recursive: true });
  return {
    home,
    config: {
      format: 1 as const,
      provider: "daytona" as const,
      root,
      runnerVersion: "test",
      toolchainImage: `sha256:${"a".repeat(64)}`,
      registryHosts: [],
    },
  };
}

it("allocates the isolated app PTY without overriding persistent native permissions", async () => {
  const { home, config } = await fixture();
  vi.stubEnv("OPENAI_API_KEY", "host-key-must-not-be-inherited");
  const terminal = await openCodexTerminal(config, home, "app", {
    cols: 100,
    rows: 30,
  });
  const creates = mocks.docker.mock.calls
    .map(([args]) => args)
    .filter((args) => args[0] === "create");
  const container = creates.find((args) => args.includes("--tty"));
  expect(container).toContain("/tmp:rw,nosuid,nodev,size=268435456,uid=1000,gid=1000");
  expect(container[container.indexOf("--memory") + 1]).toBe("1g");
  expect(container[container.indexOf("--memory-swap") + 1]).toBe("1g");
  expect(container.some((arg: string) => arg.startsWith("/tmp:") && arg.includes(",exec"))).toBe(false);
  expect(container).toEqual(
    expect.arrayContaining([
      "--interactive",
      "--tty",
      "--read-only",
      "1000:1000",
      "ALL",
      "no-new-privileges:true",
      `type=bind,source=${home},target=/codex`,
      `type=bind,source=${config.root}/workspaces/app,target=/workspace`,
      `type=bind,source=${config.root}/metadata/terminal-attachments/app,target=/softbox/attachments,readonly`,
      "TERM=xterm-256color",
      "CI=",
      "CODEX_HOME=/codex",
      "/workspace",
      "100",
      "30",
      "/opt/softbox/node_modules/.bin/codex",
      ...CODEX_TERMINAL_ARGS,
    ]),
  );
  expect(container).not.toContain("app-server");
  expect(container).not.toContain("--sandbox");
  expect(container).not.toContain("--ask-for-approval");
  expect(mocks.spawn.mock.calls[0][1]).toEqual([
    "--host=unix:///var/run/docker.sock",
    "start",
    "--attach",
    "--interactive",
    expect.stringMatching(/^softbox-harness-/),
  ]);
  expect(mocks.spawn.mock.calls[0][2].env).toEqual({
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: "/tmp",
  });
  await terminal.resize({ cols: 80, rows: 24 });
  expect(mocks.resize).toHaveBeenCalledWith(
    expect.stringMatching(/^softbox-harness-/),
    { cols: 80, rows: 24 },
  );
  await terminal.close();
  expect(await readdir(join(config.root, "metadata", "egress"))).toEqual([]);
});

it.each(["terminal", "app-server"] as const)(
  "allows configured package registries through the Codex %s workspace proxy",
  async (mode) => {
    const { home, config: originalConfig } = await fixture();
    const config = { ...originalConfig, registryHosts: ["registry.npmjs.org", "registry.example.com"] };
    const process = mode === "terminal"
      ? await openCodexTerminal(config, home, "app", { cols: 80, rows: 24 })
      : await openHarnessProcess(config, home, "app");
    try {
      const egressRoot = join(config.root, "metadata", "egress");
      const [proxyDirectory] = await readdir(egressRoot);
      const proxy = JSON.parse(await readFile(join(egressRoot, proxyDirectory, "config.json"), "utf8"));
      expect(proxy.hosts).toEqual([
        "api.openai.com",
        "auth.openai.com",
        "chatgpt.com",
        "ab.chatgpt.com",
        "registry.npmjs.org",
        "registry.example.com",
      ]);
      const container = mode === "terminal"
        ? mocks.docker.mock.calls.map(([args]) => args).find(args => args.includes("--tty"))
        : mocks.spawn.mock.calls[0][1];
      const url = `http://job:${proxy.token}@192.0.2.1:3128`;
      for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "npm_config_https_proxy", "npm_config_proxy"]) {
        expect(container).toContain(`${key}=${url}`);
      }
      expect(container).toContain("127.0.0.1");
      expect(container).not.toContain("--network=host");
    } finally {
      await process.close();
    }
  },
);

it("cleans both containers, the network, and proxy configuration if the Docker attach client cannot start", async () => {
  const { home, config } = await fixture();
  mocks.spawn.mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      kill: vi.fn(),
    });
    setTimeout(() => child.emit("error", new Error("Docker unavailable")), 0);
    return child;
  });
  await expect(
    openCodexTerminal(config, home, "app", { cols: 80, rows: 24 }),
  ).rejects.toThrow("Docker unavailable");
  const commands = mocks.docker.mock.calls.map(([args]) => args);
  expect(commands.filter((args) => args[0] === "rm")).toHaveLength(2);
  expect(commands).toContainEqual([
    "network",
    "rm",
    expect.stringMatching(/-net$/),
  ]);
  expect(await readdir(join(config.root, "metadata", "egress"))).toEqual([]);
});

it("mounts the owner app catalog and other app source read-only while keeping the current app writable", async () => {
  const { home, config } = await fixture();
  const root = join(config.root, "metadata", "read-view");
  const source = join(config.root, "workspaces", "crm");
  await mkdir(root, { recursive: true });
  await mkdir(source, { recursive: true });
  const close = vi.fn(async () => {});
  const view = { root, sources: [{ source, target: "/apps/crm/source" }], close, refresh: vi.fn(async () => {}) };
  const terminal = await openCodexTerminal(config, home, "app", { cols: 80, rows: 24 }, undefined, undefined, view);
  const container = mocks.docker.mock.calls.map(([args]) => args).find(args => args.includes("--tty"));
  expect(container).toContain(`type=bind,source=${config.root}/workspaces/app,target=/workspace`);
  expect(container).toContain(`type=bind,source=${root},target=/apps,readonly`);
  expect(container).toContain(`type=bind,source=${source},target=/apps/crm/source,readonly`);
  expect(container).toContain(`developer_instructions=${JSON.stringify(APP_READ_INSTRUCTIONS)}`);
  expect(container.some((arg: string) => arg.startsWith("type=bind,") && arg.includes("/volumes/"))).toBe(false);
  await terminal.close();
  expect(close).toHaveBeenCalledOnce();
});

it("starts the real OpenCode TUI in a PTY with private credentials and preview events", async () => {
  const { openOpenCodeTerminal } = await import("../../src/harnesses/transport");
  const { home, config } = await fixture();
  const auth = join(home, "connection.json");
  const terminal = await openOpenCodeTerminal(config, home, "app", { cols: 80, rows: 24 }, async () => {}, auth);
  const creates = mocks.docker.mock.calls.map(([args]) => args).filter(args => args[0] === "create");
  const container = creates.find(args => args.includes("--tty"));
  expect(container).toEqual(expect.arrayContaining([
    `type=bind,source=${home},target=/native`,
    `type=bind,source=${auth},target=/native-connection.json,readonly`,
    "node", "/opt/softbox/opencode-terminal.mjs",
  ]));
  expect(container).toContain("/tmp:rw,nosuid,nodev,size=268435456,uid=1000,gid=1000,exec");
  expect(container[container.indexOf("--memory") + 1]).toBe("2g");
  expect(container[container.indexOf("--memory-swap") + 1]).toBe("2g");
  expect(container.join(" ")).not.toContain("app-server");
  expect(container.join(" ")).not.toContain("native-harness.mjs");
  const directories = await readdir(join(config.root, "metadata", "egress"));
  const proxy = JSON.parse(await readFile(join(config.root, "metadata", "egress", directories[0], "config.json"), "utf8"));
  expect(proxy.hosts).toContain("opencode.ai");
  expect(proxy.hosts).not.toContain("auth.openai.com");
  await terminal.close();
});
