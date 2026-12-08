import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../../convex/schema";
const modules = {
  "../../../convex/migrateSandbox.ts": () => import("../../../convex/migrateSandbox"),
  "../../../convex/_generated/server.js": () => import("../../../convex/_generated/server.js"),
};
const args = { workspaceId: "owner-workspace", oldSandboxId: "old", newSandboxId: "new", operation: "deploy:replacement" };
async function fixture() {
  const t = convexTest(schema, modules);
  const id = await t.run(ctx => ctx.db.insert("workspaces", {
    workspaceId: args.workspaceId, ownerId: "owner", sandboxId: "old", connectionRevision: 4, operation: args.operation,
  }));
  return { t, id };
}
describe("operator sandbox replacement", () => {
  it("preserves workspace identity and settings while replacing the sandbox", async () => {
    const {t,id} = await fixture();
    await t.mutation("migrateSandbox:replace" as any, args);
    const workspace = await t.run(ctx => ctx.db.get(id));
    expect(workspace).toMatchObject({ workspaceId: args.workspaceId, ownerId: "owner", sandboxId: "new", connectionRevision: 5, operation: args.operation });
    expect(await t.run(ctx => ctx.db.query("securityEvents").collect())).toHaveLength(1);
  });
  it("refuses a stale source, missing lock or active job", async () => {
    const {t,id} = await fixture();
    for (const overrides of [{oldSandboxId:"unexpected"},{operation:"deploy:wrong"},{newSandboxId:"old"}]) {
      await expect(t.mutation("migrateSandbox:replace" as any, {...args,...overrides})).rejects.toThrow();
    }
    await t.run(ctx => ctx.db.insert("jobs", {workspaceId:args.workspaceId,appId:"app",prompt:"busy",status:"running",submittedAt:1}));
    await expect(t.mutation("migrateSandbox:replace" as any,args)).rejects.toThrow("Wait for running jobs");
    expect((await t.run(ctx => ctx.db.get(id)))?.sandboxId).toBe("old");
  });
});
