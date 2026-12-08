import { describe, expect, it } from "vitest";
import type { WorkerConfig } from "../src/config";
import { resolveBoxEngineContext } from "../src/boxEngines";

function buildWorkerConfig(overrides?: Partial<WorkerConfig>): WorkerConfig {
  return {
    convexUrl: "https://example.convex.cloud",
    agentCommand: "codex",
    agentModel: "gpt-5.4",
    redisUrl: "redis://127.0.0.1:6379",
    artifactStorageProvider: "r2",
    artifactStorageLabel: "R2",
    r2Endpoint: "https://example.r2.cloudflarestorage.com",
    r2Bucket: "softbox-r2",
    r2AccessKeyId: "key",
    r2SecretAccessKey: "secret",
    publicDevelopmentUrl: "https://cdn.example.com",
    s3Api: "https://example.r2.cloudflarestorage.com/softbox-r2",
    appId: "vite-default",
    pollIntervalMs: 1500,
    staleJobTimeoutMs: 120000,
    queueName: "softbox-jobs",
    queueConcurrency: 1,
    queueAttempts: 2,
    queueBackoffMs: 800,
    r2UploadConcurrency: 6,
    projectRoot: "/tmp/softbox",
    ...overrides,
  };
}

describe("resolveBoxEngineContext", () => {
  it("keeps a secondary box thread separate from the app thread", () => {
    const context = resolveBoxEngineContext({
      config: buildWorkerConfig(),
      appId: "demo",
      liveAppRoot: "/tmp/apps/demo",
      appConfig: {
        appId: "demo",
        name: "Demo",
        codexThreadId: "primary-thread",
        primaryBox: { boxId: "codex:demo" } as any,
        box: {
          boxId: "review:demo",
          engine: "codex",
          sessionId: null,
          policy: { readOnly: true, proposalOnly: true },
        } as any,
      },
    });
    expect(context).toMatchObject({
      engine: "codex",
      provider: "openai",
      sessionId: null,
      policy: { readOnly: true, proposalOnly: true },
    });
  });
  it("does not require a box for a new Vite app", () => {
    expect(
      resolveBoxEngineContext({
        config: buildWorkerConfig(),
        appId: "demo",
        liveAppRoot: "/tmp/apps/demo",
        appConfig: { appId: "demo", name: "Demo" },
      }),
    ).toBeNull();
  });
});
