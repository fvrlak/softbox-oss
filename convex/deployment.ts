import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { runtimeWorkspace } from "./ownership";

// No expiring lease: a timed-out runner must never allow another writer to
// switch files while the first deployment is still executing remote commands.
export const acquire = mutation({
  args: { token: v.string(), operation: v.string(), sandboxId: v.string() },
  handler: async (ctx, args) => {
    const workspace = await runtimeWorkspace(ctx, args.token);
    if (!["staging", "production"].includes(process.env.SOFTBOX_ENVIRONMENT ?? ""))
      throw new Error("Hosted environment required.");
    if (
      !args.operation.startsWith("deploy:") ||
      workspace.sandboxId !== args.sandboxId
    )
      throw new Error("Deployment identity mismatch.");
    if (workspace.operation)
      throw new Error("Workspace operation already active.");
    await ctx.db.patch(workspace._id, {
      operation: args.operation,
      operationAt: Date.now(),
      runtimeStatus: "deploying",
    });
  },
});
export const inspect = query({
  args: { token: v.string(), operation: v.string() },
  handler: async (ctx, args) => {
    const workspace = await runtimeWorkspace(ctx, args.token);
    if (workspace.operation !== args.operation)
      throw new Error("Deployment lock lost.");
    const jobs = await ctx.db.query("jobs").collect();
    const apps = await ctx.db.query("apps").collect();
    return {
      running: jobs.filter(
        (j) =>
          j.workspaceId === workspace.workspaceId && j.machineId === workspace.machineId && j.status === "running",
      ).length,
      appIds: apps
        .filter((a) => a.workspaceId === workspace.workspaceId && a.machineId === workspace.machineId)
        .map((a) => a.appId),
    };
  },
});
export const release = mutation({
  args: { token: v.string(), operation: v.string(), healthy: v.boolean() },
  handler: async (ctx, args) => {
    const workspace = await runtimeWorkspace(ctx, args.token);
    if (workspace.operation !== args.operation)
      throw new Error("Deployment lock lost.");
    await ctx.db.patch(workspace._id, {
      operation: undefined,
      runtimeStatus: args.healthy ? "ready" : "error",
    });
  },
});

export const beginCreate = mutation({
  args: { token: v.string(), operation: v.string() },
  handler: async (ctx, args) => {
    const workspace = await runtimeWorkspace(ctx, args.token);
    if (workspace.operation || !args.operation.startsWith("create:"))
      throw new Error("Wait for the workspace operation to finish.");
    await ctx.db.patch(workspace._id, {
      operation: args.operation,
      operationAt: Date.now(),
    });
  },
});
export const endCreate = mutation({
  args: { token: v.string(), operation: v.string() },
  handler: async (ctx, args) => {
    const workspace = await runtimeWorkspace(ctx, args.token);
    if (
      workspace.operation !== args.operation ||
      !args.operation.startsWith("create:")
    )
      throw new Error("App creation lock lost.");
    await ctx.db.patch(workspace._id, { operation: undefined });
  },
});

// Operator diagnostics remain available without contacting or waking Daytona.
export const jobDiagnostics = query({
  args: { token: v.string(), jobId: v.id("jobs") },
  handler: async (ctx, args) => {
    const workspace = await runtimeWorkspace(ctx, args.token);
    const job = await ctx.db.get(args.jobId);
    if (!job || job.workspaceId !== workspace.workspaceId || job.machineId !== workspace.machineId)
      throw new Error("Job unavailable.");
    const run = await ctx.db
      .query("pipelineRuns")
      .withIndex("by_jobId", (q) => q.eq("jobId", job._id))
      .first();
    const stages =
      run && run.workspaceId === workspace.workspaceId
        ? (
            await ctx.db
              .query("pipelineStages")
              .withIndex("by_runId_and_sortOrder", (q) =>
                q.eq("runId", run._id),
              )
              .take(100)
          )
            .filter((stage) => stage.workspaceId === workspace.workspaceId)
            .map(({ key, status, startedAt, endedAt, detail }) => ({
              key,
              status,
              startedAt,
              endedAt,
              detail: detail?.slice(-65536),
            }))
        : [];
    return {
      jobId: job._id,
      appId: job.appId,
      status: job.status,
      submittedAt: job.submittedAt,
      claimedAt: job.claimedAt,
      failureStage: job.failureStage,
      buildError: job.buildError?.slice(-65536),
      stages,
    };
  },
});
