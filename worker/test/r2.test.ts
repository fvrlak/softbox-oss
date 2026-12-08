import { describe, expect, it, vi } from "vitest";
import { R2Uploader } from "../src/r2";
import type { WorkerConfig } from "../src/config";

function buildConfig(overrides?: Partial<WorkerConfig>): WorkerConfig {
  return {
    convexUrl: "https://example.convex.cloud",
    agentCommand: "codex",
    agentModel: "gpt-5.4-mini",
    redisUrl: "redis://127.0.0.1:6379",
    artifactStorageProvider: "minio",
    artifactStorageLabel: "MinIO",
    r2Endpoint: "http://127.0.0.1:9000",
    r2Bucket: "softbox-artifacts",
    r2AccessKeyId: "softbox",
    r2SecretAccessKey: "r2-fixture-secret",
    publicDevelopmentUrl: "http://127.0.0.1:9000/softbox-artifacts",
    s3Api: "http://127.0.0.1:9000/softbox-artifacts",
    appId: "demo",
    pollIntervalMs: 1500,
    staleJobTimeoutMs: 1800000,
    queueName: "softbox-jobs",
    queueConcurrency: 1,
    queueAttempts: 2,
    queueBackoffMs: 800,
    r2UploadConcurrency: 2,
    projectRoot: "/tmp/softbox",
    ...overrides,
  };
}

describe("R2Uploader", () => {
  it("rejects concurrent upload failures without leaking unhandled rejections", async () => {
    const uploader = new R2Uploader(buildConfig());
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    try {
      (uploader as any).objectExists = vi.fn().mockResolvedValue(false);
      (uploader as any).client = {
        send: vi
          .fn()
          .mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:9000")),
      };

      await expect(
        uploader.uploadArtifacts([
          {
            key: "apps/demo/v1/entry.js",
            body: new Uint8Array([1, 2, 3]),
            contentType: "text/javascript",
          },
          {
            key: "apps/demo/v1/manifest.json",
            body: new Uint8Array([4, 5, 6]),
            contentType: "application/json",
          },
        ]),
      ).rejects.toThrow("ECONNREFUSED");

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });
});


describe("artifact deletion", () => {
  it("rejects partial storage failures so the purge remains retryable", async () => {
    const uploader = new R2Uploader(buildConfig());
    const send = vi.fn()
      .mockResolvedValueOnce({ Contents: [{ Key: "apps/demo/v1/entry.js" }] })
      .mockResolvedValueOnce({ Errors: [{ Key: "apps/demo/v1/entry.js", Code: "AccessDenied" }] });
    (uploader as any).client = { send };
    await expect(uploader.deleteAppArtifacts("demo")).rejects.toThrow("AccessDenied");
  });
  it("deletes only the exact app prefix and follows pagination", async () => {
    const uploader = new R2Uploader(buildConfig());
    const send = vi.fn()
      .mockResolvedValueOnce({ Contents: [{ Key: "apps/demo/v1/entry.js" }], IsTruncated: true, NextContinuationToken: "next" })
      .mockResolvedValueOnce({ Contents: [{ Key: "apps/demo/v2/entry.js" }] })
      .mockResolvedValueOnce({});
    (uploader as any).client = { send };
    await expect(uploader.deleteAppArtifacts("demo")).resolves.toEqual({ deleted: 2 });
    expect(send.mock.calls[0][0].input.Prefix).toBe("apps/demo/");
    expect(send.mock.calls[1][0].input.ContinuationToken).toBe("next");
    expect(send.mock.calls[2][0].input.Delete.Objects).toEqual([
      { Key: "apps/demo/v1/entry.js" }, { Key: "apps/demo/v2/entry.js" },
    ]);
  });
});
