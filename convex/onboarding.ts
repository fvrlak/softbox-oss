import { mutation } from "./_generated/server";
import { v } from "convex/values";
import { userWorkspace } from "./ownership";
import {
  assertExecutionAvailable,
  MACHINE_OFFLINE_AFTER_MS,
} from "../worker/src/shared/machineProtocol";

export const complete = mutation({
  args: { skipHarness: v.boolean() },
  handler: async (ctx, args) => {
    const workspace = await userWorkspace(ctx);
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    if (
      !machine ||
      machine.revokedAt !== undefined ||
      machine.ownerId !== workspace.ownerId ||
      machine.workspaceId !== workspace.workspaceId ||
      !machine.credentialPublicKey ||
      !machine.heartbeatAt ||
      Date.now() - machine.heartbeatAt >= MACHINE_OFFLINE_AFTER_MS ||
      !["ready", "busy"].includes(machine.connectionStatus) ||
      !machine.capabilities.appRequests
    )
      throw new Error("Finish connecting your machine before continuing.");
    for (const table of ["daytonaSetups", "vpsSetups"] as const) {
      const setup = await ctx.db
        .query(table)
        .withIndex("by_workspace", (q) =>
          q.eq("workspaceId", workspace.workspaceId),
        )
        .unique();
      if (setup?.state === "running")
        throw new Error("Wait for machine setup to finish.");
    }
    if (!args.skipHarness) {
      if (!workspace.execution)
        throw new Error("Connect a harness or choose Set up later.");
      assertExecutionAvailable(workspace.execution, machine.connections);
    }
    await ctx.db.patch(workspace._id, { onboardingCompleted: true });
  },
});
