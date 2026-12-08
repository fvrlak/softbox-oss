import { streamedRun } from "./codexStreamFixture";
import { afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ start: vi.fn(), resume: vi.fn() }));
vi.mock("@openai/codex-sdk", () => ({
  Codex: class {
    startThread(...args: any[]) { const thread = mocks.start(...args); return { ...thread, runStreamed: streamedRun(thread.run) }; }
    resumeThread(...args: any[]) { const thread = mocks.resume(...args); return { ...thread, runStreamed: streamedRun(thread.run) }; }
  },
}));
import { runCodexSdk, type AgentCliConfig } from "../src/agent";
let counter = 0;
afterEach(() => vi.useRealTimers());
const config = (): AgentCliConfig => ({
  appId: `recovery-${++counter}`,
  command: "codex",
  projectRoot: "/workspace",
  liveAppRoot: "/workspace/apps/test",
  liveAppLabel: "Test",
});
const missing = new Error(
  "Codex Exec exited with code 1: Error: thread/resume failed: no rollout found for thread id old-thread (code -32600)",
);
describe("Codex missing conversation recovery", () => {
  it("lets a long-running Codex turn finish without a wall-clock cutoff", async () => {
    vi.useFakeTimers();
    let finish!: (value: { finalResponse: string }) => void;
    const run = vi.fn(
      (_prompt: string, options?: { signal?: AbortSignal }) =>
        new Promise<{ finalResponse: string }>((resolve, reject) => {
          finish = resolve;
          options?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    mocks.start.mockReturnValue({ id: "long-turn", run });
    let settled = false;
    const pending = runCodexSdk(config(), "Build a substantial app");
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(settled).toBe(false);
    finish({ finalResponse: "App built" });
    expect((await pending).stdout).toBe("App built");
  });
  it("retries the same request once in a new thread and retains the new ID for subsequent turns", async () => {
    const old = { id: "old-thread", run: vi.fn().mockRejectedValue(missing) };
    const fresh = {
      id: "new-thread",
      run: vi.fn().mockResolvedValue({ finalResponse: "done" }),
    };
    mocks.resume.mockReturnValue(old);
    mocks.start.mockReturnValue(fresh);
    const cfg = config();
    const progress = vi.fn();
    const result = await runCodexSdk(cfg, "change the app", {
      threadId: "old-thread",
    }, progress);
    expect(progress).toHaveBeenCalledWith("done", "reply");
    expect(result.codexThreadId).toBe("new-thread");
    expect(result.metrics.reusedThread).toBe(false);
    expect(fresh.run.mock.calls[0][0]).toBe("change the app");
    expect(fresh.run).toHaveBeenCalledWith("change the app");
    await runCodexSdk(cfg, "follow up", { threadId: "new-thread" });
    expect(fresh.run).toHaveBeenCalledTimes(2);
    expect(old.run).toHaveBeenCalledTimes(1);
  });
  it.each([
    "rate limited",
    "network disconnected",
    "thread/resume: authentication failed",
  ])("does not repeat execution on %s", async (message) => {
    const fresh = vi.fn();
    mocks.start.mockImplementation(fresh);
    mocks.resume.mockReturnValue({
      id: "old-thread",
      run: vi.fn().mockRejectedValue(new Error(message)),
    });
    await expect(
      runCodexSdk(config(), "request", { threadId: "old-thread" }),
    ).rejects.toThrow("Check local Codex authentication");
    expect(fresh).not.toHaveBeenCalled();
  });
  it("does not loop if the fresh thread also fails", async () => {
    mocks.resume.mockReturnValue({
      id: "old-thread",
      run: vi.fn().mockRejectedValue(missing),
    });
    const run = vi.fn().mockRejectedValue(new Error("new execution failed"));
    mocks.start.mockReturnValue({ id: "new-thread", run });
    await expect(
      runCodexSdk(config(), "request", { threadId: "old-thread" }),
    ).rejects.toThrow("Check local Codex authentication");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
