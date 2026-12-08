// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexAdapter, apiModels } from "../../src/harnesses/codex";
import { CredentialStore, privateJson } from "../../src/harnesses/store";
// Unit tests use the host user's temporary directory. The UID-1000 ownership
// boundary is verified by the real Docker acceptance runs on both providers.
vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  chown: vi.fn(async () => {}),
}));
const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "codex-adapter-"));
  roots.push(root);
  const config = {
    format: 1 as const,
    provider: "vps" as const,
    root,
    runnerVersion: "test",
    toolchainImage: `sha256:${"a".repeat(64)}`,
    registryHosts: [],
  };
  const store = new CredentialStore(root);
  await store.advance("chatgpt");
  const home = await store.home(1);
  await privateJson(join(home, "auth.json"), {
    tokens: {
      access_token: "original-access-token",
      refresh_token: "original-refresh-token",
    },
  });
  const open = vi.fn(async (_config, home: string) => {
    const rpc = new EventEmitter() as any;
    rpc.request = vi.fn(async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "model/list")
        return {
          data: [
            { model: "actual-model", hidden: false },
            { model: "hidden-model", hidden: true },
          ],
          nextCursor: null,
        };
      if (method === "thread/start" || method === "thread/resume")
        return { thread: { id: "test-thread" } };
      if (method === "turn/start") {
        await privateJson(join(home, "auth.json"), {
          tokens: {
            access_token: "refreshed-access-token",
            refresh_token: "refreshed-refresh-token",
          },
        });
        return { turn: { id: "turn" } };
      }
      throw Error("unexpected method");
    });
    rpc.close = () => rpc.emit("closed");
    return { rpc, close: async () => rpc.close() };
  });
  return { store, adapter: new CodexAdapter(config, open as any), open, home };
}
it("lists native models but rejects the retired custom Codex edit path", async () => {
  const { adapter, open } = await fixture();
  expect((await adapter.status()).models).toEqual(["actual-model"]);
  const calls = open.mock.calls.length;
  await expect(adapter.run({ appId: "app", model: "actual-model", connectionRevision: 1, prompt: "x" })).rejects.toThrow("native terminal");
  expect(open.mock.calls).toHaveLength(calls);
});
it("rejects revoked API credentials without reflecting provider response bodies", async () => {
  const request = vi
    .fn()
    .mockResolvedValue(
      new Response("secret echoed by provider", { status: 401 }),
    );
  await expect(apiModels("private-api-key", request)).rejects.toThrow(
    "Reconnect",
  );
  expect(request.mock.calls[0][1].redirect).toBe("error");
});
