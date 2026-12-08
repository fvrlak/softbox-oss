// @vitest-environment node
import { expect, test, vi, afterEach } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import {
  createBackupStore,
  loadBackupStorage,
} from "../src/appBackend/backupStorage";
const env = {
  SOFTBOX_BACKUP_ENDPOINT: "https://account.r2.cloudflarestorage.com",
  SOFTBOX_BACKUP_BUCKET: "private-recovery",
  SOFTBOX_BACKUP_ACCESS_KEY_ID: "test-id",
  SOFTBOX_BACKUP_SECRET_ACCESS_KEY: "test-secret",
  SOFTBOX_BACKUP_ENCRYPTION_KEY: "ab".repeat(32),
  SOFTBOX_BACKUP_RETENTION_DAYS: "30",
  SOFTBOX_BACKUP_PRIVATE_OFF_MACHINE: "true",
};
afterEach(() => vi.restoreAllMocks());
test("requires explicit private external configuration and separate backup credentials", () => {
  expect(() => loadBackupStorage({})).toThrow("Missing backup configuration");
  expect(loadBackupStorage(env).retentionDays).toBe(30);
  for (const endpoint of [
    "http://127.0.0.1:9000",
    "https://localhost",
    "https://10.1.2.3",
    "https://user:password@example.com",
    "https://example.com/bucket",
  ])
    expect(() =>
      loadBackupStorage({ ...env, SOFTBOX_BACKUP_ENDPOINT: endpoint }),
    ).toThrow();
  expect(() =>
    loadBackupStorage({ ...env, SOFTBOX_BACKUP_PRIVATE_OFF_MACHINE: "false" }),
  ).toThrow();
  expect(() =>
    loadBackupStorage({ ...env, SOFTBOX_BACKUP_RETENTION_DAYS: "0" }),
  ).toThrow();
  expect(() =>
    loadBackupStorage({ ...env, SOFTBOX_BACKUP_ENCRYPTION_KEY: "bad" }),
  ).toThrow();
});
test("S3 transport uses dedicated bucket, immutable puts and paginated scoped retention listings", async () => {
  const send = vi.spyOn(S3Client.prototype, "send");
  send.mockResolvedValueOnce({} as never);
  const store = createBackupStore(loadBackupStorage(env));
  await store.put("prefix/new", Buffer.from("encrypted"));
  expect((send.mock.calls[0][0] as any).input).toMatchObject({
    Bucket: "private-recovery",
    Key: "prefix/new",
    IfNoneMatch: "*",
  });
  send.mockResolvedValueOnce({
    Contents: [{ Key: "prefix/old", LastModified: new Date(0) }],
    IsTruncated: true,
    NextContinuationToken: "page2",
  } as never);
  send.mockResolvedValueOnce({
    Contents: [{ Key: "prefix/new", LastModified: new Date(1) }],
    IsTruncated: false,
  } as never);
  expect(await store.list("prefix/")).toHaveLength(2);
  expect((send.mock.calls[2][0] as any).input).toMatchObject({
    Prefix: "prefix/",
    ContinuationToken: "page2",
  });
  send.mockResolvedValueOnce({ IsTruncated: true } as never);
  await expect(store.list("prefix/")).rejects.toThrow("Incomplete");
});
