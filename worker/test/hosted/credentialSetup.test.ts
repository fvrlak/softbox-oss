/// <reference types="vite/client" />
// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { generateKeyPair, exportJWK } from "jose";
import { mkdtemp, rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import schema from "../../../convex/schema";
import { bindTestMachines, testMachineToken } from "./machineFixture";
import {
  keyFingerprint,
  sealCredential,
} from "../../src/shared/credentialEnvelope";
import {
  CredentialEnrollment,
  machineEncryptionKey,
  openSetup,
} from "../../src/harnesses/enrollment";
import { assertSession, secretRedactor } from "../../src/harnesses/codex";
import { CredentialStore, readPrivate } from "../../src/harnesses/store";
const modules = import.meta.glob("../../../convex/**/*.ts");
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function root() {
  const r = await mkdtemp(join(tmpdir(), "credentials-"));
  roots.push(r);
  return r;
}
it.each(["codex", "claude-code", "opencode"])("encrypts %s setup without a provider selector and rejects tampering, expiry, wrong machine and grant", async (consumer) => {
  const r = await root();
  const key = await machineEncryptionKey(r);
  expect((await machineEncryptionKey(r)).fingerprint).toBe(key.fingerprint);
  const grant = {
    _id: "grant",
    machineId: "machine",
    workspaceId: "workspace",
    nonce: "a".repeat(64),
    expiresAt: Date.now() + 10000,
  };
  const data = {
    grantId: grant._id,
    machineId: grant.machineId,
    workspaceId: grant.workspaceId,
    nonce: grant.nonce,
    expiresAt: grant.expiresAt,
    consumer,
    action: "api-key",
    apiKey: "private-api-key",
    replyKey: key.publicKey,
  };
  const encrypted = await sealCredential(key.publicKey, data);
  expect(encrypted).not.toContain(data.apiKey);
  expect((await openSetup(encrypted, key.privateKey, grant)).apiKey).toBe(
    data.apiKey,
  );
  for (const change of [
    { machineId: "other" },
    { workspaceId: "other" },
    { _id: "other" },
    { expiresAt: 1 },
    { nonce: "other" },
  ])
    await expect(
      openSetup(encrypted, key.privateKey, { ...grant, ...change }),
    ).rejects.toThrow();
  await expect(
    openSetup(encrypted.slice(0, -20) + "x".repeat(20), key.privateKey, grant),
  ).rejects.toThrow();
});
it("owner-issued encrypted grants have one atomic consumer and cannot cross owners or revoked machines", async () => {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "alice" }),
    bob = t.withIdentity({ subject: "bob" });
  await alice.mutation("machines:provision" as any, {});
  await bob.mutation("machines:provision" as any, {});
  await bindTestMachines(t);
  const key = await machineEncryptionKey(await root());
  await t.run(async (ctx) => {
    const machine = await ctx.db
      .query("machines")
      .filter((q) => q.eq(q.field("ownerId"), "alice"))
      .first();
    await ctx.db.patch(machine!._id, { publicKeyFingerprint: key.fingerprint });
  });
  await expect(
    t.mutation("credentialSetup:publishKey" as any, {
      token: "bad",
      publicKey: JSON.stringify(key.publicKey),
    }),
  ).rejects.toThrow();
  await t.mutation("credentialSetup:publishKey" as any, {
    token: testMachineToken,
    publicKey: JSON.stringify(key.publicKey),
  });
  await expect(
    alice.mutation("credentialSetup:begin" as any, {
      fingerprint: "f".repeat(64),
      nonce: "1".repeat(64),
    }),
  ).rejects.toThrow();
  const grant = await alice.mutation("credentialSetup:begin" as any, {
    fingerprint: key.fingerprint,
    nonce: "1".repeat(64),
  });
  const encrypted = await sealCredential(key.publicKey, {
    ...grant,
    consumer: "codex",
    action: "status",
    replyKey: key.publicKey,
  });
  await expect(
    bob.mutation("credentialSetup:submit" as any, {
      grantId: grant.grantId,
      envelope: encrypted,
    }),
  ).rejects.toThrow();
  await expect(
    alice.mutation("credentialSetup:submit" as any, {
      grantId: grant.grantId,
      envelope: "plaintext-secret",
    }),
  ).rejects.toThrow();
  await alice.mutation("credentialSetup:submit" as any, {
    grantId: grant.grantId,
    envelope: encrypted,
  });
  await expect(
    alice.mutation("credentialSetup:submit" as any, {
      grantId: grant.grantId,
      envelope: encrypted,
    }),
  ).rejects.toThrow();
  const results = await Promise.all([
    t.mutation("credentialSetup:take" as any, { token: testMachineToken }),
    t.mutation("credentialSetup:take" as any, { token: testMachineToken }),
  ]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const records = await t.run((ctx) =>
    ctx.db.query("credentialSetups").collect(),
  );
  expect(records[0].envelope).toBeUndefined();
  await expect(
    bob.query("credentialSetup:result" as any, { grantId: grant.grantId }),
  ).rejects.toThrow();
  await t.run((ctx) =>
    ctx.db.patch(grant.machineId, { revokedAt: Date.now() }),
  );
  await expect(
    t.mutation("credentialSetup:take" as any, { token: testMachineToken }),
  ).rejects.toThrow();
});
it("fences disconnected revisions, rejects cross-context sessions and refuses symlink credential files", async () => {
  const r = await root();
  const store = new CredentialStore(r);
  await store.advance("chatgpt");
  const state = await store.state();
  await store.disconnect();
  expect((await store.state()).revision).toBeGreaterThan(state.revision);
  expect((await store.state()).method).toBeNull();
  const session = {
    appId: "app",
    harness: "codex" as const,
    connectionRevision: 1,
    model: "model",
    id: "thread-id",
  };
  for (const args of [
    ["other", 1, "model"],
    ["app", 2, "model"],
    ["app", 1, "other"],
  ] as const)
    expect(() => assertSession(session, args[0], args[1], args[2])).toThrow();
  const file = join(r, "link");
  await symlink("/etc/passwd", file);
  await expect(readPrivate(file)).rejects.toThrow();
  const redact = secretRedactor({
    tokens: {
      access_token: "private-secret-value",
      refresh_token: "private-refresh-value",
    },
  });
  expect(redact("private-secret-value private-refresh-value")).toBe(
    "[redacted] [redacted]",
  );
});

it("keeps enrollment exclusive while a native status request is pending", async () => {
  const r = await root();
  const key = await machineEncryptionKey(r);
  const grant = {
    _id: "grant", machineId: "machine", workspaceId: "workspace",
    nonce: "a".repeat(64), expiresAt: Date.now() + 10000,
  };
  const envelope = await sealCredential(key.publicKey, {
    ...grant, _id: undefined, grantId: grant._id, consumer: "codex",
    action: "status", replyKey: key.publicKey,
  });
  let finish!: (value: unknown) => void;
  const status = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const mutation = vi.fn(async (name: string) =>
    name === "credentialSetup:take" ? { ...grant, envelope } : undefined,
  );
  const enrollment = new CredentialEnrollment({ root: r } as any, { status } as any);
  const client = { mutation } as any;
  await enrollment.poll(client, "machine-token");
  expect(enrollment.busy).toBe(true);
  await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(1));
  await enrollment.poll(client, "machine-token");
  expect(mutation.mock.calls.filter(([name]) => name === "credentialSetup:take")).toHaveLength(1);
  finish({ authenticated: true, models: ["native-model"], revision: 1 });
  await vi.waitFor(() => expect(enrollment.busy).toBe(false));
  expect(mutation.mock.calls.some(([name]) => name === "credentialSetup:finish")).toBe(true);
});
