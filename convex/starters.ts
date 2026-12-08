import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { authenticateMachine, hashSecret } from "./machineAuth";
import { userWorkspace } from "./ownership";
import { starterCatalog } from "../worker/src/shared/starters";

export const status = query({
  args: {},
  handler: async (ctx) => {
    const workspace = await userWorkspace(ctx);
    const records = await ctx.db
      .query("starterInstalls")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .collect();
    return {
      complete: starterCatalog.every((s) =>
        records.some((r) => r.key === s.key && r.state !== "installing"),
      ),
      records,
    };
  },
});
// Workspace-wide reservation survives machine changes and intentional deletion.
// A new machine cannot silently adopt or reinstall an old machine's app.
export const reserve = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { workspace, machine } = await authenticateMachine(ctx, token);
    const records = await ctx.db
      .query("starterInstalls")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .collect();
    for (const starter of starterCatalog) {
      if (records.some((r) => r.key === starter.key)) continue;
      const appId = `app_${(await hashSecret(`${workspace.workspaceId}:${starter.key}`)).slice(0, 32)}`;
      const id = await ctx.db.insert("starterInstalls", {
        workspaceId: workspace.workspaceId,
        machineId: machine._id,
        appId,
        key: starter.key,
        revision: starter.revision,
        state: "installing",
      });
      records.push((await ctx.db.get(id))!);
    }
    if (
      records.some(
        (r) => r.state === "installing" && r.machineId !== machine._id,
      )
    )
      throw new Error(
        "Starter setup belongs to your previous machine. Reconnect that machine to finish setup.",
      );
    return records;
  },
});
