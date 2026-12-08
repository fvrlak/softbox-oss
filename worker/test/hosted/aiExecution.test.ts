import { afterEach, expect, it, vi } from "vitest";
import { runCodexSdk, getCodexThreadKey } from "../../src/agent";
const config = { appId: "app", command: "codex", projectRoot: "/tmp/app", liveAppRoot: "/tmp/app", liveAppLabel: "App" };
afterEach(() => vi.unstubAllEnvs());
it("blocks legacy hosted SDK execution even with an operator key", async () => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging"); vi.stubEnv("OPENAI_API_KEY", "operator-secret");
  await expect(runCodexSdk(config, "prompt")).rejects.toThrow("portable machine-local harness");
});
it("separates session keys by credential revision, harness and model", () => {
  const baseline = getCodexThreadKey(config);
  for(const change of [{ connectionRevision: 2 }, { harness: "claude-code" as const }, { model: "different-model" }]) expect(getCodexThreadKey({ ...config, ...change })).not.toBe(baseline);
});
