import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "../../../convex/schema";
import { internalAction } from "../../../convex/_generated/server";
import { hashSecret } from "../../../convex/machineAuth";

const modules = {
  "../../../convex/_generated/server.js": () =>
    import("../../../convex/_generated/server.js"),
  "../../../convex/vpsSetup.ts": () => import("../../../convex/vpsSetup"),
  "../../../convex/vpsProvision.ts": async () => ({
    run: internalAction({ handler: () => null }),
  }),
  "../../../convex/daytonaSetup.ts": () =>
    import("../../../convex/daytonaSetup"),
  "../../../convex/daytonaProvision.ts": async () => ({
    run: internalAction({ handler: () => null }),
  }),
  "../../../convex/machines.ts": () => import("../../../convex/machines"),
  "../../../convex/credentialSetup.ts": () =>
    import("../../../convex/credentialSetup"),
  "../../../convex/machineRouting.ts": () =>
    import("../../../convex/machineRouting"),
  "../../../convex/connections.ts": () => import("../../../convex/connections"),
};
const input = {
  token: "server",
  host: "34.78.194.7",
  port: 22,
  username: "ubuntu",
  endpoint: "https://34-78-194-7.sslip.io",
  installation: "a".repeat(32),
  encryptedSecret: "v1.encrypted-ssh-credentials",
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server");
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
async function fixture() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "alice" }),
    bob = t.withIdentity({ subject: "bob" });
  await alice.mutation("vpsSetup:request" as any, input);
  const row = (await t.run((ctx) => ctx.db.query("vpsSetups").unique()))!;
  const args = { id: row._id, generation: row.generation };
  const claim = await t.mutation("vpsSetup:claim" as any, args);
  return { t, alice, bob, row, args, lease: { ...args, lease: claim.lease } };
}
it("requires signed-in ownership and server-encrypted intake, exposes only safe status, and ignores duplicate clicks", async () => {
  const { t, alice, bob, row } = await fixture();
  await expect(t.mutation("vpsSetup:request" as any, input)).rejects.toThrow(
    "Sign in",
  );
  await expect(
    alice.mutation("vpsSetup:request" as any, { ...input, token: "wrong" }),
  ).rejects.toThrow("Server authentication");
  await alice.mutation("vpsSetup:request" as any, input);
  const rows = await t.run((ctx) => ctx.db.query("vpsSetups").collect());
  expect(rows).toHaveLength(1);
  expect(rows[0].generation).toBe(1);
  expect(rows[0].installation).toBe(row.installation);
  const status = await alice.query("vpsSetup:status" as any, {});
  expect(status).toMatchObject({ state: "running", host: input.host });
  expect(JSON.stringify(status)).not.toContain("encrypted");
  expect(await bob.query("vpsSetup:status" as any, {})).toBeNull();
  await bob.mutation("vpsSetup:cancel" as any, {});
  expect((await alice.query("vpsSetup:status" as any, {})).state).toBe(
    "running",
  );
});
it("blocks simultaneous manual and Daytona setup", async () => {
  const { alice } = await fixture();
  await expect(
    alice.mutation("machines:beginPairing" as any, {
      provider: "vps",
      endpoint: input.endpoint,
      codeHash: "b".repeat(64),
      publicKeyFingerprint: "c".repeat(64),
    }),
  ).rejects.toThrow("Wait for machine setup");
  await alice.mutation("connections:save" as any, {
    token: "server",
    provider: "daytona",
    encryptedSecret: "encrypted",
  });
  await expect(
    alice.mutation("daytonaSetup:request" as any, {}),
  ).rejects.toThrow("Wait for machine setup");
});
it("deletes SSH credentials on failure and resumes the same pinned installation with newly supplied credentials", async () => {
  const { t, alice, row, lease, args } = await fixture();
  await t.mutation("vpsSetup:advance" as any, {
    ...lease,
    hostKey: "d".repeat(64),
    phase: "installing",
    message: "Installing",
  });
  const next = await t.mutation("vpsSetup:claim" as any, args);
  await t.mutation("vpsSetup:finish" as any, {
    ...args,
    lease: next.lease,
    error: "Failed",
  });
  expect(
    (await t.run((ctx) => ctx.db.get(row._id)))?.encryptedSecret,
  ).toBeUndefined();
  vi.setSystemTime(Date.now() + 11000);
  await alice.mutation("vpsSetup:request" as any, {
    ...input,
    installation: "e".repeat(32),
    encryptedSecret: "v1.replacement",
  });
  expect(await t.run((ctx) => ctx.db.get(row._id))).toMatchObject({
    installation: row.installation,
    hostKey: "d".repeat(64),
    generation: 2,
    phase: "installing",
    encryptedSecret: "v1.replacement",
  });
  expect(await t.mutation("vpsSetup:claim" as any, args)).toBeNull();
  await expect(
    t.mutation("vpsSetup:advance" as any, {
      ...lease,
      phase: "checking",
      message: "Stale",
    }),
  ).rejects.toThrow("expired");
});
it.each(["cancel", "expire", "timedOut"])(
  "forgets SSH credentials and invalidates invitations on %s",
  async (operation) => {
    const { t, alice, row, lease, args } = await fixture();
    await t.run((ctx) =>
      ctx.db.patch(row._id, { phase: "pairing", hostKey: "d".repeat(64) }),
    );
    await t.mutation("vpsSetup:approve" as any, {
      ...lease,
      codeHash: "b".repeat(64),
      fingerprint: "c".repeat(64),
    });
    if (operation === "cancel")
      await alice.mutation("vpsSetup:cancel" as any, {});
    else
      await t.mutation(
        `vpsSetup:${operation}` as any,
        operation === "expire" ? args : lease,
      );
    expect(await t.run((ctx) => ctx.db.get(row._id))).toMatchObject({
      state: "error",
    });
    expect(
      (await t.run((ctx) => ctx.db.get(row._id)))?.encryptedSecret,
    ).toBeUndefined();
    expect(
      (await t.run((ctx) => ctx.db.query("machinePairings").unique()))
        ?.consumedAt,
    ).toBeDefined();
    await expect(t.query("vpsSetup:context" as any, lease)).rejects.toThrow(
      "expired",
    );
  },
);
it("requires the correct live machine before success, deletes credentials, and auto-verifies its fingerprint", async () => {
  const { t, alice, row, lease } = await fixture();
  const code = "b".repeat(64),
    fingerprint = "c".repeat(64);
  await t.run((ctx) =>
    ctx.db.patch(row._id, { phase: "pairing", hostKey: "d".repeat(64) }),
  );
  await t.mutation("vpsSetup:approve" as any, {
    ...lease,
    codeHash: await hashSecret(code),
    fingerprint,
  });
  const paired = await t.mutation("machines:redeemPairing" as any, {
    code,
    publicKeyFingerprint: fingerprint,
    credentialHash: "e".repeat(64),
    runnerVersion: "5",
    protocolVersion: 1,
  });
  await t.run((ctx) =>
    ctx.db.patch(row._id, { phase: "checking", machineId: paired.machineId }),
  );
  await expect(t.mutation("vpsSetup:finish" as any, lease)).rejects.toThrow(
    "not ready",
  );
  expect(
    (await alice.query("credentialSetup:status" as any, {}))
      .automaticallyVerified,
  ).toBe(false);
  await t.run((ctx) =>
    ctx.db.patch(paired.machineId, {
      connectionStatus: "ready",
      heartbeatAt: Date.now(),
      credentialPublicKey: "{}",
      capabilities: {
        appRequests: true,
        jobs: true,
        metrics: true,
        lifecycle: ["restart-runner"],
      },
    }),
  );
  await t.mutation("vpsSetup:finish" as any, lease);
  expect(
    (await t.run((ctx) => ctx.db.get(row._id)))?.encryptedSecret,
  ).toBeUndefined();
  expect(
    (await alice.query("credentialSetup:status" as any, {}))
      .automaticallyVerified,
  ).toBe(true);
  // Disconnecting never lets a delayed worker revive this identity.
  await alice.mutation("machines:revoke" as any, {
    machineId: paired.machineId,
  });
  expect(await alice.query("vpsSetup:status" as any, {})).toBeNull();
  vi.setSystemTime(Date.now() + 11000);
  await alice.mutation("vpsSetup:request" as any, {
    ...input,
    installation: "f".repeat(32),
  });
  expect(await t.run((ctx) => ctx.db.get(row._id))).toMatchObject({
    installation: "f".repeat(32),
    phase: "package",
    generation: 2,
  });
  expect(
    (await t.run((ctx) => ctx.db.get(row._id)))?.machineId,
  ).toBeUndefined();
});
