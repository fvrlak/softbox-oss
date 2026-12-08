import { bindTestMachines, testMachineToken } from "./machineFixture";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../../convex/schema";
const modules = {
  "../../../convex/appUpdates.ts": () => import("../../../convex/appUpdates"),
  "../../../convex/deployment.ts": () => import("../../../convex/deployment"),
  "../../../convex/_generated/server.js": () =>
    import("../../../convex/_generated/server.js"),
};
const auth = { token: testMachineToken, operation: "deploy:app-update:test" };
const args = { ...auth, appId: "app_c5056a44" };
beforeEach(() => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  vi.stubEnv("SOFTBOX_WORKSPACE_ID", "workspace");
});
afterEach(() => vi.unstubAllEnvs());
async function fixture() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("workspaces", {
      ownerId: "alice",
      workspaceId: "workspace",
      sandboxId: "sandbox",
      connectionRevision: 0,
    });
    const active = await ctx.db.insert("versions", {
      workspaceId: "workspace",
      appId: args.appId,
      versionNumber: 1,
      status: "active",
      runtimeHealth: "healthy",
      manifestUrl: "/old.json",
      buildLog: "",
      stateJson: '{"score":7}',
      createdAt: 1,
    });
    await ctx.db.insert("apps", {
      workspaceId: "workspace",
      appId: args.appId,
      name: "Snake",
      activeVersionId: active,
      currentStateJson: '{"score":42}',
      lastBuildError: null,
      lastRuntimeError: null,
      updatedAt: 1,
    });
  });
  await bindTestMachines(t);
  return t;
}
describe("staging app candidate publication", () => {
  it("requires staging identity, fixture ownership and the shared maintenance lock", async () => {
    const t = await fixture();
    await expect(t.query("appUpdates:snapshot" as any, args)).rejects.toThrow(
      "lock",
    );
    await t.mutation("deployment:acquire" as any, {
      ...auth,
      sandboxId: "sandbox",
    });
    await expect(
      t.query("appUpdates:snapshot" as any, { ...args, token: "other" }),
    ).rejects.toThrow("authentication");
    await expect(
      t.query("appUpdates:snapshot" as any, { ...args, appId: "other" }),
    ).rejects.toThrow("fixture");
    vi.stubEnv("SOFTBOX_ENVIRONMENT", "production");
    await expect(t.query("appUpdates:snapshot" as any, args)).rejects.toThrow(
      "lock",
    );
  });
  it("publishes a pending-health preview without promoting or resetting saved state; retries are idempotent", async () => {
    const t = await fixture();
    await t.mutation("deployment:acquire" as any, {
      ...auth,
      sandboxId: "sandbox",
    });
    const before = await t.query("appUpdates:snapshot" as any, args);
    const candidate = {
      ...args,
      versionNumber: 2,
      manifestUrl: "/candidate.json",
      buildLog: "",
      files: [{ path: "src/App.tsx", content: "new" }],
    };
    const id = await t.mutation("appUpdates:recordCandidate" as any, candidate);
    expect(
      await t.mutation("appUpdates:recordCandidate" as any, candidate),
    ).toBe(id);
    const after = await t.query("appUpdates:snapshot" as any, args);
    expect(after.app).toEqual(before.app);
    expect(after.versions).toHaveLength(2);
    expect(after.versions.find((v: any) => v._id === id)).toMatchObject({
      status: "ready",
      runtimeHealth: "pending",
      stateJson: '{"score":42}',
    });
    await expect(
      t.mutation("appUpdates:recordCandidate" as any, {
        ...candidate,
        manifestUrl: "/stale.json",
      }),
    ).rejects.toThrow("Version changed");
  });
  it("refuses source publication while an agent job is running", async () => {
    const t = await fixture();
    await t.mutation("deployment:acquire" as any, {
      ...auth,
      sandboxId: "sandbox",
    });
    await t.run((ctx) =>
      ctx.db.insert("jobs", {
        workspaceId: "workspace",
        appId: args.appId,
        prompt: "edit",
        status: "running",
        submittedAt: 1,
      }),
    );
    await expect(t.query("appUpdates:snapshot" as any, args)).rejects.toThrow(
      "active jobs",
    );
  });
});

it("SQLite fixture publication requires a backend digest and leaves activation pending", async () => {
  const t = await fixture();
  await t.run(async (ctx) => {
    const app = (await ctx.db.query("apps").collect())[0];
    await ctx.db.patch(app._id, { appId: "app_sqlitephase5" });
    await ctx.db.patch(app.activeVersionId!, {
      appId: "app_sqlitephase5",
      backendDigest: "a".repeat(64),
    });
  });
  await t.mutation("deployment:acquire" as any, {
    ...auth,
    sandboxId: "sandbox",
  });
  const candidate = {
    ...auth,
    appId: "app_sqlitephase5",
    versionNumber: 2,
    manifestUrl: "/sqlite.json",
    buildLog: "",
    files: [],
  };
  await expect(
    t.mutation("appUpdates:recordCandidate" as any, candidate),
  ).rejects.toThrow("digest");
  const id = await t.mutation("appUpdates:recordCandidate" as any, {
    ...candidate,
    backendDigest: "b".repeat(64),
  });
  const state = await t.query("appUpdates:snapshot" as any, {
    ...auth,
    appId: candidate.appId,
  });
  expect(state.app.activeVersionId).not.toBe(id);
  expect(state.versions.find((v: any) => v._id === id)).toMatchObject({
    backendDigest: "b".repeat(64),
    runtimeHealth: "pending",
  });
});
