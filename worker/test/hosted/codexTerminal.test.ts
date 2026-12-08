// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexTerminalManager } from "../../src/harnesses/codexTerminal";
import { MachineValidationUnavailable } from "../../src/harnesses/machine";
import { CredentialStore, privateJson } from "../../src/harnesses/store";
import type { TerminalEvent } from "../../src/shared/codexTerminal";
import type { openCodexTerminal } from "../../src/harnesses/transport";
import type { AppReadAccess } from "../../src/runner/appReadAccess";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  chown: vi.fn(async () => {}),
}));
const roots: string[] = [];
const managers: CodexTerminalManager[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.close()));
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
  vi.useRealTimers();
});

async function fixture(readApps?: (appId: string) => Promise<AppReadAccess>, harness: "codex" | "opencode" = "codex") {
  const root = await mkdtemp(join(tmpdir(), "codex-terminal-"));
  roots.push(root);
  const store = new CredentialStore(root, harness);
  await store.advance("chatgpt");
  await privateJson(join(await store.home(1), harness === "opencode" ? "native-auth.json" : "auth.json"), {
    tokens: { access_token: "original-token" },
  });
  const transports: any[] = [];
  const validate = vi.fn(async () => {});
  const launch = vi.fn(async (..._args: Parameters<typeof openCodexTerminal>) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const input: Buffer[] = [];
    child.stdin.on("data", (data) => input.push(Buffer.from(data)));
    const transport = {
      child,
      input,
      resize: vi.fn(async () => {}),
      close: vi.fn(async () => {
        child.emit("close", 0, null);
      }),
    };
    transports.push(transport);
    return transport as any;
  });
  const manager = new CodexTerminalManager(
    {
      format: 1,
      provider: "daytona",
      root,
      runnerVersion: "test",
      toolchainImage: `sha256:${"a".repeat(64)}`,
      registryHosts: [],
    },
    launch,
    undefined,
    validate,
    readApps,
    harness,
  );
  managers.push(manager);
  return { manager, store, launch, transports, validate };
}
const size = { cols: 100, rows: 30 };

it("restores a native screen without replaying queries and answers DSR while detached", async () => {
  const { manager, transports } = await fixture();
  const session = await manager.open("app", 1, { cols: 80, rows: 24 });
  transports[0].child.stdout.write("\x1b[2J\x1b[Hnative screen\x1b[6n");
  const first = await session.snapshot();
  expect(first.snapshot).toContain("native screen");
  expect(first.snapshot).not.toContain("\x1b[6n");
  expect(Buffer.concat(transports[0].input).toString()).toBe("\x1b[1;14R");
  await session.resize({ cols: 90, rows: 30 });
  expect((await session.snapshot()).size).toEqual({ cols: 90, rows: 30 });
  expect((await session.snapshot()).sequence).toBe(1);
});

it("shares concurrent opens for an app, isolates other apps, and preserves native settings on reopen", async () => {
  const { manager, launch } = await fixture();
  const [first, second, other] = await Promise.all([
    manager.open("app", 1, size),
    manager.open("app", 1, size),
    manager.open("other", 1, size),
  ]);
  expect(first).toBe(second);
  expect(other.id).not.toBe(first.id);
  expect(launch).toHaveBeenCalledTimes(2);
  const home = launch.mock.calls.find((call) => call[2] === "app")![1];
  const config = await readFile(join(home, "config.toml"), "utf8");
  expect(config).toContain('approval_policy = "never"');
  expect(config).toContain('sandbox_mode = "danger-full-access"');
  await writeFile(join(home, "config.toml"), config + 'model = "native-selection"\n');
  expect(await manager.open("app", 1, { cols: 120, rows: 40 })).toBe(first);
  expect(launch).toHaveBeenCalledTimes(2);
  expect(await readFile(join(home, "config.toml"), "utf8")).toContain(
    "native-selection",
  );
  expect(launch.mock.calls.find((call) => call[2] === "other")![1]).not.toBe(home);
  await first.close();
  const reopened = await manager.open("app", 1, size);
  expect(reopened.id).not.toBe(first.id);
  expect(launch.mock.calls[2][1]).toBe(home);
  expect(await readFile(join(home, "config.toml"), "utf8")).toBe(
    config + 'model = "native-selection"\n',
  );
});

it("passes input and terminal controls unchanged and detaches views without stopping the process", async () => {
  const { manager, transports } = await fixture();
  const session = await manager.open("app", 1, size);
  const events: TerminalEvent[] = [];
  const detach = session.attach((event) => events.push(event));
  const unicode = Buffer.from("\x1b[32mHello 🐍\x1b[0m");
  transports[0].child.stdout.write(unicode.subarray(0, 16));
  transports[0].child.stdout.write(unicode.subarray(16));
  expect(
    events
      .filter((e) => e.type === "output")
      .map((e) => e.data)
      .join(""),
  ).toBe(unicode.toString());
  const cursor = (events.at(-1) as any).sequence;
  detach();
  transports[0].child.stdout.write("still running");
  expect(events).toHaveLength(2);
  expect(transports[0].close).not.toHaveBeenCalled();
  const reopened: TerminalEvent[] = [];
  session.attach((event) => reopened.push(event), cursor);
  expect(reopened).toEqual([
    { type: "output", sequence: cursor + 1, data: "still running" },
  ]);
  await session.write("/model\r\x1b[200~multiline\npaste\x1b[201~");
  await session.resize({ cols: 80, rows: 24 });
  await session.interrupt();
  expect(Buffer.concat(transports[0].input).toString()).toBe(
    "/model\r\x1b[200~multiline\npaste\x1b[201~\x03",
  );
  expect(transports[0].resize).toHaveBeenCalledWith({ cols: 80, rows: 24 });
  expect(session.running).toBe(true);
});

it("shares the exact native auth file and never restores a stale app copy on exit", async () => {
  const { manager, store, launch, transports } = await fixture();
  const session = await manager.open("app", 1, size);
  const events: TerminalEvent[] = [];
  session.attach((event) => events.push(event));
  const home = launch.mock.calls[0][1];
  await privateJson(join(home, "auth.json"), {
    tokens: { access_token: "stale-token" },
  });
  expect(launch.mock.calls[0][5]).toBe(join(store.connectionHome(1), "auth.json"));
  await privateJson(join(store.connectionHome(1), "auth.json"), {
    tokens: { access_token: "refreshed-token" },
  });
  transports[0].child.emit("close", 17, null);
  await session.closed;
  expect(events.at(-1)).toEqual({ type: "exit", exitCode: 17, signal: null });
  expect(
    await readFile(join(store.connectionHome(1), "auth.json"), "utf8"),
  ).toContain("refreshed-token");
  await expect(readFile(join(home, "auth.json"))).rejects.toThrow();
  expect(manager.size).toBe(0);
  await expect(session.write("x")).rejects.toThrow("exited");
});

it("fences active sessions and future opens after disconnect without restoring old authentication", async () => {
  const { manager, store, transports } = await fixture();
  const session = await manager.open("app", 1, size);
  await store.disconnect();
  await vi.waitFor(() => expect(transports[0].close).toHaveBeenCalled(), {
    timeout: 2500,
  });
  await session.closed;
  await expect(manager.open("app", 1, size)).rejects.toThrow("Reconnect");
  await expect(
    readFile(join(store.connectionHome(1), "auth.json")),
  ).rejects.toThrow();
});

it("keeps native turns alive during brief validation outages but closes after the grace", async () => {
  const { manager, transports, validate } = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  const session = await manager.open("app", 1, size);
  validate.mockRejectedValue(new MachineValidationUnavailable());
  await vi.waitFor(() => expect(validate).toHaveBeenCalledTimes(2), { timeout: 2500 });
  expect(session.running).toBe(true);
  expect(transports[0].close).not.toHaveBeenCalled();
  await expect(manager.open("other", 1, size)).rejects.toThrow("unavailable");
  validate.mockResolvedValue(undefined);
  await vi.waitFor(() => expect(validate.mock.calls.length).toBeGreaterThan(3), { timeout: 2500 });
  expect(session.running).toBe(true);
  validate.mockRejectedValue(new MachineValidationUnavailable());
  vi.setSystemTime(Date.now() + 31_000);
  await vi.waitFor(() => expect(transports[0].close).toHaveBeenCalled(), { timeout: 2500 });
  await session.closed;
});

it("closes immediately on explicit validation denial or credential disconnect during an outage", async () => {
  const { manager, store, transports, validate } = await fixture();
  await manager.open("app", 1, size);
  validate.mockRejectedValue(new Error("Machine revoked"));
  await vi.waitFor(() => expect(transports[0].close).toHaveBeenCalled(), { timeout: 2500 });
  validate.mockResolvedValue(undefined);
  const session = await manager.open("other", 1, size);
  validate.mockRejectedValue(new MachineValidationUnavailable());
  await store.disconnect();
  await vi.waitFor(() => expect(transports[1].close).toHaveBeenCalled(), { timeout: 2500 });
  await session.closed;
});

it("bounds detached output and rejects oversized input, invalid dimensions, and unsafe app IDs", async () => {
  const { manager, transports } = await fixture();
  const session = await manager.open("app", 1, size);
  for (let i = 0; i < 600; i++)
    transports[0].child.stdout.write("x".repeat(8192));
  expect(transports[0].child.stdout.isPaused()).toBe(true);
  await vi.waitFor(() => {
    expect(transports[0].child.stdout.readableLength).toBe(0);
    expect(transports[0].child.stdout.writableLength).toBe(0);
  }, { timeout: 5000 });
  await session.snapshot();
  expect(session.firstSequence).toBeGreaterThan(1);
  await expect(session.write("x".repeat(65537))).rejects.toThrow("limit");
  await expect(session.resize({ cols: 0, rows: 24 })).rejects.toThrow();
  await expect(manager.open("../other", 1, size)).rejects.toThrow();
  expect(transports[0].resize).not.toHaveBeenCalled();
});

it("purges authentication when container startup fails", async () => {
  const { manager, store, launch } = await fixture();
  launch.mockRejectedValueOnce(new Error("container unavailable"));
  await expect(manager.open("app", 1, size)).rejects.toThrow("unavailable");
  const home = launch.mock.calls[0][1];
  await expect(readFile(join(home, "auth.json"))).rejects.toThrow();
  expect(manager.size).toBe(0);
  expect((await store.state()).method).toBe("chatgpt");
});

it("passes owner read access to native launch and cleans it if launch fails", async () => {
  const view = { root: "/trusted/view", sources: [], refresh: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const readApps = vi.fn(async () => view);
  const { manager, launch } = await fixture(readApps);
  await manager.open("app", 1, size);
  expect(readApps).toHaveBeenCalledWith("app");
  expect(launch.mock.calls[0][6]).toBe(view);
  launch.mockRejectedValueOnce(new Error("container unavailable"));
  await expect(manager.open("other", 1, size)).rejects.toThrow("unavailable");
  expect(readApps).toHaveBeenLastCalledWith("other");
  expect(view.close).toHaveBeenCalledOnce();
});

it("keeps OpenCode credentials and terminal history separate from Codex and fences key changes", async () => {
  vi.useFakeTimers();
  const { manager, store, launch, transports } = await fixture(undefined, "opencode");
  const session = await manager.open("app", 1, size);
  expect(launch.mock.calls[0][5]).toBe(join(store.connectionHome(1), "native-auth.json"));
  expect(launch.mock.calls[0][1]).toContain("/credentials/harnesses/opencode/terminal-");
  expect(await manager.open("app", 1, size)).toBe(session);
  await store.advance(null);
  await vi.advanceTimersByTimeAsync(1000);
  await session.closed;
  expect(transports[0].close).toHaveBeenCalled();
});
