import { describe, expect, it } from "vitest";
import type { WorkerConfig } from "../src/config";
import { buildRewriteAgentConfig } from "../src/jobs";

function buildWorkerConfig(overrides?: Partial<WorkerConfig>): WorkerConfig {
  return {
    convexUrl: "https://example.convex.cloud",
    agentCommand: "codex",
    agentModel: "gpt-5.4-mini",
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

describe("buildRewriteAgentConfig", () => {
  it("runs a new app with Codex and no box provisioning", () => {
    const config = buildRewriteAgentConfig({
      config: buildWorkerConfig(),
      appId: "new-app",
      selectedBoxId: null,
      liveAppRoot: "/tmp/softbox/apps/new-app",
      liveAppLabel: "New app",
      boxEngineContext: null,
    });
    expect(config).toMatchObject({
      command: "codex",
      model: "gpt-5.4-mini",
      appId: "new-app",
      boxId: null,
      liveAppRoot: "/tmp/softbox/apps/new-app",
    });
  });
  it.each(["codex", "claude-code", "opencode"] as const)(
    "pins the %s model and connection even when defaults change",
    (harness) => {
      const config = buildRewriteAgentConfig({
        config: buildWorkerConfig({ agentModel: "new-default" }),
        appId: "app",
        selectedBoxId: "box",
        liveAppRoot: "/tmp/app",
        liveAppLabel: "App",
        boxEngineContext: { model: "new-box-default", boxId: "box" } as any,
        execution: {
          harness,
          model: "submitted-model",
          connectionRevision: 7,
        },
      });
      expect(config.harness).toBe(harness);
      expect(config.model).toBe("submitted-model");
      expect(config.connectionRevision).toBe(7);
    },
  );
});
