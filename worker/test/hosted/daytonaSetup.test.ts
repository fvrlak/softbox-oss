import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { internalAction } from "../../../convex/_generated/server";
import schema from "../../../convex/schema";
import { hashSecret } from "../../../convex/machineAuth";
import { bindTestMachines, testMachineToken } from "./machineFixture";
const modules = {
  "../../../convex/deployment.ts": () => import("../../../convex/deployment"),
  "../../../convex/daytonaSetup.ts": () =>
    import("../../../convex/daytonaSetup"),
  "../../../convex/daytonaProvision.ts": async () => ({
    run: internalAction({ handler: () => null }),
  }),
  "../../../convex/connections.ts": () => import("../../../convex/connections"),
  "../../../convex/machines.ts": () => import("../../../convex/machines"),
  "../../../convex/_generated/server.js": () =>
    import("../../../convex/_generated/server.js"),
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
  const alice = t.withIdentity({ subject: "alice" });
  await alice.mutation("connections:save" as any, {
    token: "server",
    provider: "daytona",
    encryptedSecret: "encrypted",
  });
  return { t, alice, bob: t.withIdentity({ subject: "bob" }) };
}
async function setupRow(t: any) {
  return t.run((ctx: any) => ctx.db.query("daytonaSetups").unique());
}

it("allows key validation before provisioning and scopes it to the signed-in owner", async () => {
  const { t, alice, bob } = await fixture();
  expect(
    await alice.query("connections:infrastructureTarget" as any, {
      token: "server",
    }),
  ).toEqual({});
  expect(
    (await alice.query("connections:status" as any, {})).workspace,
  ).toBeNull();
  await expect(
    t.query("connections:infrastructureTarget" as any, { token: "server" }),
  ).rejects.toThrow("Sign in");
  await expect(
    alice.query("connections:infrastructureTarget" as any, { token: "wrong" }),
  ).rejects.toThrow("Server authentication");
  expect((await bob.query("connections:status" as any, {})).daytona).toBe(
    false,
  );
});

it("provisions only the authenticated owner and makes repeated setup clicks idempotent", async () => {
  const { t, alice, bob } = await fixture();
  await expect(t.mutation("daytonaSetup:request" as any, {})).rejects.toThrow(
    "Sign in",
  );
  await expect(bob.mutation("daytonaSetup:request" as any, {})).rejects.toThrow(
    "Connect your Daytona",
  );
  await alice.mutation("daytonaSetup:request" as any, {});
  await alice.mutation("daytonaSetup:request" as any, {});
  const rows = await t.run((ctx) => ctx.db.query("workspaces").collect());
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    ownerId: "alice",
    workspaceId: "workspace:alice",
    sandboxId: "",
  });
  expect(await setupRow(t)).toMatchObject({
    ownerId: "alice",
    generation: 1,
    phase: "package",
  });
  expect(await bob.query("daytonaSetup:status" as any, {})).toBeNull();
  await expect(
    alice.mutation("machines:beginPairing" as any, {
      provider: "vps",
      endpoint: "https://example.com",
      codeHash: "a".repeat(64),
      publicKeyFingerprint: "b".repeat(64),
    }),
  ).rejects.toThrow("Wait for machine setup");
});

it("serializes workers, resumes the same sandbox, and fences stale retries", async () => {
  const { t, alice } = await fixture();
  await alice.mutation("daytonaSetup:request" as any, {});
  const row = await setupRow(t);
  const args = { id: row._id, generation: 1 };
  const claim = await t.mutation("daytonaSetup:claim" as any, args);
  expect(await t.mutation("daytonaSetup:claim" as any, args)).toBeNull();
  await t.mutation("daytonaSetup:advance" as any, {
    ...args,
    lease: claim.lease,
    phase: "installing",
    message: "Installing",
    sandboxId: "retained-sandbox",
  });
  const next = await t.mutation("daytonaSetup:claim" as any, args);
  await t.mutation("daytonaSetup:finish" as any, {
    ...args,
    lease: next.lease,
    error: "Retry",
  });
  await alice.mutation("daytonaSetup:request" as any, {});
  expect(await setupRow(t)).toMatchObject({
    generation: 2,
    phase: "installing",
    sandboxId: "retained-sandbox",
  });
  await expect(
    t.mutation("daytonaSetup:advance" as any, {
      ...args,
      lease: next.lease,
      phase: "checking",
      message: "Stale",
    }),
  ).rejects.toThrow("expired");
  expect(await t.mutation("daytonaSetup:claim" as any, args)).toBeNull();
});

it("pairs using machine-generated credentials and refuses success without live readiness", async () => {
  const { t, alice } = await fixture();
  await alice.mutation("daytonaSetup:request" as any, {});
  const row = await setupRow(t);
  await t.run((ctx) =>
    ctx.db.patch(row._id, { phase: "pairing", sandboxId: "new-sandbox" }),
  );
  const args = { id: row._id, generation: 1 };
  const claim = await t.mutation("daytonaSetup:claim" as any, args);
  const lease = { ...args, lease: claim.lease };
  const code = "a".repeat(64),
    fingerprint = "b".repeat(64);
  await t.mutation("daytonaSetup:approve" as any, {
    ...lease,
    codeHash: await hashSecret(code),
    fingerprint,
  });
  const pairings = await t.run((ctx) =>
    ctx.db.query("machinePairings").collect(),
  );
  expect(pairings[0]).toMatchObject({
    ownerId: "alice",
    workspaceId: "workspace:alice",
    providerRef: "new-sandbox",
  });
  const identity = await t.mutation("machines:redeemPairing" as any, {
    code,
    publicKeyFingerprint: fingerprint,
    credentialHash: "c".repeat(64),
    runnerVersion: "5",
    protocolVersion: 1,
  });
  await t.mutation("daytonaSetup:advance" as any, {
    ...lease,
    phase: "checking",
    message: "Checking",
    machineId: identity.machineId,
  });
  const next = await t.mutation("daytonaSetup:claim" as any, args);
  await expect(
    t.mutation("daytonaSetup:finish" as any, { ...args, lease: next.lease }),
  ).rejects.toThrow("Runner not ready");
  await alice.mutation("machines:revoke" as any, {
    machineId: identity.machineId,
  });
  await expect(
    t.query("daytonaSetup:context" as any, { ...args, lease: next.lease }),
  ).rejects.toThrow("disconnected");
  await t.mutation("daytonaSetup:finish" as any, {
    ...args,
    lease: next.lease,
    error: "Disconnected",
  });
  await expect(
    alice.mutation("daytonaSetup:request" as any, {}),
  ).rejects.toThrow("disconnected");
});
