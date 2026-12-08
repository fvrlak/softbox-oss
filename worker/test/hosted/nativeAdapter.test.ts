// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  mkdtemp,
  readFile,
  rm,
  mkdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NativeAdapter,
  nativeEvent,
  providerModels,
  type NativeHarness,
} from "../../src/harnesses/native";
import { CredentialStore, privateJson } from "../../src/harnesses/store";
import { FeatureStore } from "../../src/features/store";
import { machineRoute } from "../../src/shared/machineRoute";
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  chown: vi.fn(async () => {}),
}));
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture(id: NativeHarness, hold = false) {
  const root = await mkdtemp(join(tmpdir(), "native-harness-"));
  roots.push(root);
  const config = {
    format: 1 as const,
    provider: "vps" as const,
    root,
    runnerVersion: "test",
    toolchainImage: `sha256:${"a".repeat(64)}`,
    registryHosts: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ id: id === "opencode" ? "kimi-test" : "claude-test" }],
            has_more: false,
          }),
        ),
    ),
  );
  const calls: any[] = [];
  const open = vi.fn(async (_config, home, appId, selected) => {
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    let raw = "";
    child.stdin.on("data", (chunk: Buffer) => {
      raw += chunk;
    });
    child.stdin.on("finish", () => {
      const input = JSON.parse(raw);
      calls.push({ input, home, appId, selected });
      if (input.operation === "models") {
        child.stdout.write(
          "opencode/kimi-test\nopenai/other-provider\nopencode/unavailable\n",
        );
        child.emit("close", 0);
        return;
      }
      if (hold) return;
      const events =
        id === "claude-code"
          ? [
              {
                type: "system",
                session_id: "native-session",
                model: "claude-test",
              },
              { type: "assistant", session_id: "native-session" },
              {
                type: "result",
                subtype: "success",
                session_id: "native-session",
                result: "Edited. phase5-private-test-key",
              },
            ]
          : [
              { type: "step_start", sessionID: "native-session" },
              {
                type: "text",
                sessionID: "native-session",
                part: { text: "Edited. phase5-private-test-key" },
              },
              {
                type: "step_finish",
                sessionID: "native-session",
                part: { reason: "stop" },
              },
            ];
      for (const event of events)
        child.stdout.write(JSON.stringify(event) + "\n");
      child.emit("close", 0);
    });
    return {
      child,
      close: vi.fn(async () => {
        child.emit("close", 143);
      }),
    };
  });
  const adapter = new NativeAdapter(config, id, open as any);
  const login = await adapter.login("phase5-private-test-key");
  return {
    adapter,
    config,
    calls,
    open,
    login,
    model: id === "opencode" ? "opencode/kimi-test" : "claude-test",
  };
}
it.each(["claude-code", "opencode"] as const)(
  "%s uses discovered models, streams bounded progress and resumes only its app context",
  async (id) => {
    const f = await fixture(id);
    expect(f.login.models).toEqual([f.model]);
    const progress = vi.fn();
    const input = {
      appId: "app",
      model: f.model,
      connectionRevision: f.login.revision,
      prompt: "edit",
      onProgress: progress,
    };
    const first = await f.adapter.run(input);
    expect(first.text).toBe("Edited. [redacted]");
    expect(progress).toHaveBeenCalledOnce();
    expect((await f.adapter.run(input)).resumed).toBe(true);
    expect(f.calls.at(-1).input.session).toBe(first.session.id);
    expect(f.calls.at(-1).selected).toEqual({
      harness: id,
      provider: id === "opencode" ? "opencode" : "anthropic",
    });
    await expect(
      f.adapter.run({ ...input, appId: "other", session: first.session }),
    ).rejects.toThrow("another app");
    await expect(
      f.adapter.run({ ...input, model: "invented" }),
    ).rejects.toThrow("model is unavailable");
    await expect(
      f.adapter.run({ ...input, connectionRevision: 99 }),
    ).rejects.toThrow("Reconnect");
    const home = f.calls.filter((c) => c.input.operation === "run")[0].home;
    await expect(
      readFile(join(home, "native-auth.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  },
);
it.each(["claude-code", "opencode"] as const)(
  "%s cancellation closes execution and removes its credential copy",
  async (id) => {
    const f = await fixture(id, true),
      abort = new AbortController();
    const pending = f.adapter.run({
      appId: "app",
      model: f.model,
      connectionRevision: 1,
      prompt: "edit",
      signal: abort.signal,
    });
    const rejected = expect(pending).rejects.toThrow("cancelled");
    await vi.waitFor(() =>
      expect(f.calls.some((c) => c.input.operation === "run")).toBe(true),
    );
    abort.abort();
    await rejected;
    const home = f.calls.at(-1).home;
    await expect(
      readFile(join(home, "native-auth.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect((await f.adapter.store.state()).method).toBe("apiKey");
  },
);
it("disconnect cancels an active operation and invalidates its revision", async () => {
  const f = await fixture("claude-code", true);
  const pending = f.adapter.run({
    appId: "app",
    model: f.model,
    connectionRevision: 1,
    prompt: "edit",
  });
  const rejected = expect(pending).rejects.toThrow("cancelled");
  await vi.waitFor(() =>
    expect(f.calls.some((c) => c.input.operation === "run")).toBe(true),
  );
  await f.adapter.disconnect();
  await rejected;
  expect((await f.adapter.status()).authenticated).toBe(false);
});
it.each(["anthropic", "opencode"] as const)(
  "handles %s rejected requests without exposing response bodies",
  async (provider) => {
    const request = vi.fn(
      async () => new Response("secret body", { status: 401 }),
    );
    await expect(
      providerModels({ provider, apiKey: "key" }, request),
    ).rejects.toThrow("Reconnect");
  },
);

it("loads the Zen catalog with the OpenCode key, excluding malformed model IDs", async () => {
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: "kimi-test" },
            { id: "deepseek-test" },
            { id: "../invalid" },
            { id: 7 },
          ],
        }),
      ),
  );
  expect(
    await providerModels(
      { provider: "opencode", apiKey: "zen-private-key" },
      request,
    ),
  ).toEqual(["kimi-test", "deepseek-test"]);
  expect(request).toHaveBeenCalledWith(
    "https://opencode.ai/zen/v1/models",
    expect.objectContaining({
      headers: { Authorization: "Bearer zen-private-key" },
      redirect: "error",
    }),
  );
});

it("keeps Zen models beyond the former 30-model cutoff and intersects native support", async () => {
  const f = await fixture("opencode");
  const models = Array.from({ length: 65 }, (_, n) => `model-${n}`);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ data: models.map((id) => ({ id })) })),
    ),
  );
  f.open.mockImplementation(async () => {
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.stdin.on("finish", () => {
      child.stdout.write(
        [
          ...models.map((id) => `opencode/${id}`),
          "opencode/not-in-zen",
          "anthropic/model-0",
        ].join("\n"),
      );
      child.emit("close", 0);
    });
    return { child, close: vi.fn(async () => {}) };
  });
  expect((await f.adapter.status()).models).toEqual(
    models.map((id) => `opencode/${id}`),
  );
});
it("does not accept failed or truncated native runs as completed candidates", () => {
  expect(
    nativeEvent("claude-code", {
      type: "result",
      subtype: "success",
      is_error: true,
    }),
  ).toMatchObject({ failed: true, complete: false });
  expect(
    nativeEvent("claude-code", {
      type: "result",
      subtype: "error_during_execution",
      result: "private",
    }),
  ).toMatchObject({ failed: true, complete: false });
  expect(
    nativeEvent("opencode", {
      type: "step_finish",
      part: { reason: "tool-calls" },
    }).complete,
  ).toBe(false);
  expect(
    nativeEvent("opencode", { type: "error", error: "private" }),
  ).toMatchObject({ failed: true, text: "" });
});
it("separates harness sessions and feature keys by consumer", async () => {
  const f = await fixture("claude-code");
  const codex = new CredentialStore(f.config.root);
  expect(codex.sessionKey("app", 1, "model")).not.toBe(
    f.adapter.store.sessionKey("app", 1, "model"),
  );
  expect((await codex.state()).method).toBeNull();
  const features = new FeatureStore(f.config.root);
  await features.save("images", "image-private-key");
  await features.save("voice", "voice-private-key");
  await expect(features.key("github")).rejects.toThrow("Connect github");
  await features.disconnect("images");
  expect(await features.connected()).toEqual(["voice"]);
  expect((await f.adapter.store.state()).method).toBe("apiKey");
});
it("only allows the exact feature and runner-control routes", () => {
  expect(machineRoute("/api/voice/command", "POST").kind).toBe("feature");
  expect(machineRoute("/__softbox/restart-runner", "POST").kind).toBe(
    "restart-runner",
  );
  for (const path of [
    "/api/features/http://localhost",
    "/api/features/github?url=x",
    "/api/features/github/../voice",
  ])
    expect(() => machineRoute(path, "POST")).toThrow();
  expect(() => machineRoute("/__softbox/restart-runner", "GET")).toThrow();
});

it("credential cleanup never follows a harness-created directory symlink on the host", async () => {
  const f = await fixture("opencode");
  const outside = join(f.config.root, "unrelated");
  await mkdir(join(outside, "share/opencode"), { recursive: true });
  const sentinel = join(outside, "share/opencode/auth.json");
  await writeFile(sentinel, "unrelated credential");
  const original = f.open.getMockImplementation()!;
  f.open.mockImplementation(async (config, home, appId, selected) => {
    if (appId) {
      await symlink(outside, join(home, ".local"));
      await writeFile(
        join(home, "opencode-auth.json"),
        "temporary selected key",
      );
    }
    return original(config, home, appId, selected);
  });
  await f.adapter.run({
    appId: "app",
    model: f.model,
    connectionRevision: 1,
    prompt: "edit",
  });
  expect(await readFile(sentinel, "utf8")).toBe("unrelated credential");
  await expect(
    readFile(join(f.calls.at(-1).home, "opencode-auth.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});
