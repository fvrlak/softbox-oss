import { convexTest } from "convex-test";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import schema from "../../../convex/schema";
import { bindTestMachines, testMachineToken } from "./machineFixture";
const modules = {
  "../../../convex/machines.ts": () => import("../../../convex/machines"),
  "../../../convex/starters.ts": () => import("../../../convex/starters"),
  "../../../convex/apps.ts": () => import("../../../convex/apps"),
  "../../../convex/agentActivity.ts": () =>
    import("../../../convex/agentActivity"),
  "../../../convex/_generated/server.js": () =>
    import("../../../convex/_generated/server.js"),
};
beforeEach(() => vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging"));
afterEach(() => vi.unstubAllEnvs());
async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "alice" });
  const bob = t.withIdentity({ subject: "bob" });
  await alice.mutation("machines:provision" as any, {});
  await bob.mutation("machines:provision" as any, {});
  await bindTestMachines(t);
  return { t, alice, bob };
}
const seed = (appId: string) => ({
  _runtimeToken: testMachineToken,
  appId,
  slug: "tasks",
  name: "Tasks",
  files: [],
  manifestUrl: `/artifacts/apps/${appId}/v1/manifest.json`,
  stateJson: "{}",
  buildLog: "Prepared starter",
  backendDigest: "a".repeat(64),
});
it("reserves once under concurrent retries and separates workspaces without a harness", async () => {
  const { t, alice, bob } = await setup();
  const [one, two] = await Promise.all([
    t.mutation("starters:reserve" as any, { token: testMachineToken }),
    t.mutation("starters:reserve" as any, { token: testMachineToken }),
  ]);
  expect(one.map((r: any) => r.appId)).toEqual(two.map((r: any) => r.appId));
  expect(one).toHaveLength(2);
  const other = await t.mutation("starters:reserve" as any, {
    token: `sbm1.${"2".repeat(64)}`,
  });
  expect(
    other.every((r: any) => one.every((a: any) => r.appId !== a.appId)),
  ).toBe(true);
  expect(
    (await alice.query("starters:status" as any, {})).records,
  ).toHaveLength(2);
  expect(
    (await bob.query("starters:status" as any, {})).records.map(
      (r: any) => r.appId,
    ),
  ).toEqual(other.map((r: any) => r.appId));
  await expect(
    t.mutation("starters:reserve" as any, { token: `sbm1.${"0".repeat(64)}` }),
  ).rejects.toThrow();
});
it("commits installation with seed, preserves lost-response retries, and retains deletion tombstones", async () => {
  const { t, alice } = await setup();
  const records = await t.mutation("starters:reserve" as any, {
    token: testMachineToken,
  });
  const appId = records[0].appId;
  await t.mutation("apps:seedApp" as any, seed(appId));
  await t.mutation("apps:seedApp" as any, seed(appId));
  expect(await alice.query("apps:listApps" as any, {})).toHaveLength(1);
  expect((await alice.query("starters:status" as any, {})).complete).toBe(
    false,
  );
  await alice.mutation("apps:deleteApp" as any, { appId });
  const retry = await t.mutation("starters:reserve" as any, {
    token: testMachineToken,
  });
  expect(retry.find((r: any) => r.appId === appId).state).toBe("deleted");
  await expect(t.mutation("apps:seedApp" as any, seed(appId))).rejects.toThrow(
    "intentionally deleted",
  );
  await t.mutation("apps:seedApp" as any, {
    ...seed(records[1].appId),
    slug: "mini-crm",
    name: "Mini CRM",
  });
  expect((await alice.query("starters:status" as any, {})).complete).toBe(true);
});
it("does not migrate partially installed starters to a replacement machine", async () => {
  const { t } = await setup();
  await t.mutation("starters:reserve" as any, { token: testMachineToken });
  await t.run(async (ctx) => {
    const workspace = (await ctx.db.query("workspaces").collect()).find(
      (w) => w.ownerId === "alice",
    )!;
    const machine = (await ctx.db.get(workspace.activeMachineId!))!;
    const { _id, _creationTime, ...copy } = machine;
    await ctx.db.patch(_id, {
      credentialHash: "f".repeat(64),
      revokedAt: Date.now(),
    });
    const replacement = await ctx.db.insert("machines", copy);
    await ctx.db.patch(workspace._id, { activeMachineId: replacement });
  });
  await expect(
    t.mutation("starters:reserve" as any, { token: testMachineToken }),
  ).rejects.toThrow("previous machine");
});
