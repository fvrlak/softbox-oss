// @vitest-environment node
import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import schema from "../../../convex/schema";
import { bindTestMachines, testExecution } from "./machineFixture";
import { allowsAccountLogin } from "../../src/shared/harnessAuth";
import { generateKeyPair, exportJWK } from "jose";
import { openSetup } from "../../src/harnesses/enrollment";
import { sealCredential } from "../../src/shared/credentialEnvelope";
const modules = import.meta.glob("../../../convex/**/*.ts");
afterEach(() => vi.unstubAllEnvs());
async function fixture(subject = "alice") {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject });
  await owner.mutation("machines:provision" as any, {});
  await bindTestMachines(t);
  await t.run(async (ctx) => {
    const machine = (await ctx.db.query("machines").collect())[0];
    await ctx.db.patch(machine._id, { credentialPublicKey: "test-public-key" });
  });
  return { t, owner };
}
it("requires a machine but allows skipping the optional harness", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "alice" });
  await owner.mutation("machines:provision" as any, {});
  await expect(
    owner.mutation("onboarding:complete" as any, { skipHarness: true }),
  ).rejects.toThrow("connecting your machine");
  await bindTestMachines(t);
  await t.run(async (ctx) => {
    const machine = (await ctx.db.query("machines").collect())[0];
    await ctx.db.patch(machine._id, { credentialPublicKey: "public-key" });
  });
  await expect(
    owner.mutation("onboarding:complete" as any, { skipHarness: false }),
  ).rejects.toThrow("Connect a harness");
  await owner.mutation("onboarding:complete" as any, { skipHarness: true });
  expect(
    (await t.run((ctx) => ctx.db.query("workspaces").unique()))
      ?.onboardingCompleted,
  ).toBe(true);
});
it("marks new workspaces for onboarding and validates a connected harness on completion", async () => {
  const { t, owner } = await fixture();
  expect(
    (await owner.query("connections:status" as any, {})).onboardingRequired,
  ).toBe(true);
  await t.run(async (ctx) => {
    const workspace = (await ctx.db.query("workspaces").unique())!;
    await ctx.db.patch(workspace._id, { execution: testExecution });
  });
  await owner.mutation("onboarding:complete" as any, { skipHarness: false });
  expect(
    (await owner.query("connections:status" as any, {})).onboardingRequired,
  ).toBe(false);
});
it("does not force existing workspaces through onboarding", async () => {
  const { t, owner } = await fixture();
  await t.run(async (ctx) => {
    const workspace = (await ctx.db.query("workspaces").unique())!;
    await ctx.db.patch(workspace._id, { onboardingCompleted: undefined });
  });
  expect(
    (await owner.query("connections:status" as any, {})).onboardingRequired,
  ).toBe(false);
});
it.each(["production", "staging"])(
  "denies a regular user's device-login grant in %s",
  async (environment) => {
    vi.stubEnv("SOFTBOX_ENVIRONMENT", environment);
    const { owner } = await fixture();
    expect(
      (await owner.query("credentialSetup:status" as any, {}))
        .allowAccountLogin,
    ).toBe(false);
    await expect(
      owner.mutation("credentialSetup:begin" as any, {
        action: "device-login",
        fingerprint: "a".repeat(64),
        nonce: "b".repeat(64),
      }),
    ).rejects.toThrow("API key");
    await expect(
      owner.mutation("credentialSetup:begin" as any, {
        action: "api-key",
        fingerprint: "a".repeat(64),
        nonce: "c".repeat(64),
      }),
    ).resolves.toHaveProperty("grantId");
  },
);
it("permits only the verified staging operator and never permits that subject in production", async () => {
  const stagingAccountLoginOwner = "user_fixture_staging";
  vi.stubEnv("SOFTBOX_STAGING_ACCOUNT_LOGIN_OWNER", undefined);
  expect(allowsAccountLogin("staging", stagingAccountLoginOwner)).toBe(false);
  vi.stubEnv("SOFTBOX_STAGING_ACCOUNT_LOGIN_OWNER", stagingAccountLoginOwner);
  expect(allowsAccountLogin("staging", stagingAccountLoginOwner)).toBe(true);
  expect(allowsAccountLogin("production", stagingAccountLoginOwner)).toBe(
    false,
  );
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  const { owner } = await fixture(stagingAccountLoginOwner);
  expect(
    (await owner.query("credentialSetup:status" as any, {})).allowAccountLogin,
  ).toBe(true);
  await expect(
    owner.mutation("credentialSetup:begin" as any, {
      action: "device-login",
      fingerprint: "a".repeat(64),
      nonce: "b".repeat(64),
    }),
  ).resolves.toHaveProperty("grantId");
});
it("rejects a tampered device-login envelope even when the client requested an API-key grant", async () => {
  const keys = await generateKeyPair("RSA-OAEP-256", {
    modulusLength: 3072,
    extractable: true,
  });
  const publicKey = await exportJWK(keys.publicKey);
  const privateKey = await exportJWK(keys.privateKey);
  const grant = {
    _id: "grant",
    machineId: "machine",
    workspaceId: "workspace",
    nonce: "n",
    expiresAt: Date.now() + 60000,
  };
  const envelope = await sealCredential(publicKey, {
    ...grant,
    _id: undefined,
    grantId: grant._id,
    consumer: "codex",
    action: "device-login",
    replyKey: publicKey,
  });
  await expect(
    openSetup(envelope, privateKey, {
      ...grant,
      action: "api-key",
      allowDeviceLogin: true,
    }),
  ).rejects.toThrow("action");
  await expect(openSetup(envelope, privateKey, grant)).rejects.toThrow(
    "API key",
  );
  await expect(
    openSetup(envelope, privateKey, {
      ...grant,
      action: "device-login",
      allowDeviceLogin: true,
    }),
  ).resolves.toHaveProperty("action", "device-login");
});
