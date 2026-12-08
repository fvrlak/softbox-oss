import {
  query,
  mutation,
  internalQuery,
  internalMutation,
} from "./_generated/server";
import { makeFunctionReference, paginationOptsValidator } from "convex/server";
import { userWorkspace } from "./ownership";
import { scheduleActivityCleanup } from "./agentActivity";
import { ConvexError, v } from "convex/values";
import { charge } from "./operationalLimits";
import {
  DAY,
  MINUTE,
  OPERATIONAL_LIMITS,
} from "../worker/src/shared/operationalLimits";

// Owner-scoped, bounded counters; no prompts, paths, credentials or provider errors.
export const usage = query({
  args: {},
  handler: async (ctx) => {
    const workspace = await userWorkspace(ctx);
    const bucket = Math.floor(Date.now() / DAY) * DAY;
    const counters = await ctx.db
      .query("operationalUsage")
      .withIndex("by_workspace_bucket", (q) =>
        q.eq("workspaceId", workspace.workspaceId).eq("bucket", bucket),
      )
      .take(32);
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    return {
      limits: OPERATIONAL_LIMITS,
      counters: counters.map(({ key, value }) => ({ key, value })),
      machine: machine
        ? {
            provider: machine.provider,
            runnerVersion: machine.runnerVersion,
            protocolVersion: machine.protocolVersion,
            connectionStatus: machine.connectionStatus,
            heartbeatAt: machine.heartbeatAt,
          }
        : null,
    };
  },
});

// Expire only diagnostic history. Apps, versions, starter tombstones, artifacts,
// service configuration and app data are never retention targets.
export const sweep = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const expired = await ctx.db
      .query("operationalUsage")
      .withIndex("by_expiry", (q) => q.lt("expiresAt", Date.now()))
      .take(100);
    for (const row of expired) await ctx.db.delete(row._id);
    const page = await ctx.db
      .query("jobs")
      .withIndex("by_submittedAt", (q) =>
        q.lt("submittedAt", Date.now() - OPERATIONAL_LIMITS.historyDays * DAY),
      )
      .filter((q) =>
        q.or(
          q.eq(q.field("status"), "completed"),
          q.eq(q.field("status"), "failed"),
        ),
      )
      .paginate({ cursor: args.cursor ?? null, numItems: 20 });
    const jobs = page.page;
    for (const job of jobs) {
      const app = await ctx.db
        .query("apps")
        .withIndex("by_appId", (q) => q.eq("appId", job.appId))
        .filter((q) => q.eq(q.field("workspaceId"), job.workspaceId))
        .first();
      if (
        app &&
        job.candidateVersionNumber &&
        job.candidateVersionNumber > (app.lastCandidateVersionNumber ?? 0)
      )
        await ctx.db.patch(app._id, {
          lastCandidateVersionNumber: job.candidateVersionNumber,
        });
      // Interrupted jobs remain actionable until explicit repair clears the pin.
      if (app?.interruptedJobId === job._id) continue;
      if (job.pipelineRunId) {
        const stages = await ctx.db
          .query("pipelineStages")
          .withIndex("by_runId_and_sortOrder", (q) =>
            q.eq("runId", job.pipelineRunId!),
          )
          .take(100);
        for (const stage of stages) await ctx.db.delete(stage._id);
        if (stages.length === 100) continue;
        if (await ctx.db.get(job.pipelineRunId))
          await ctx.db.delete(job.pipelineRunId);
        await scheduleActivityCleanup(ctx, job.pipelineRunId);
      }
      await ctx.db.delete(job._id);
    }
    if (!page.isDone || expired.length === 100)
      await ctx.scheduler.runAfter(
        1000,
        makeFunctionReference<"mutation">("operations:sweep") as any,
        { cursor: page.isDone ? null : page.continueCursor },
      );
  },
});

// Provider-facing owner requests are admitted before connection validation,
// provisioning or metrics SDK calls. Authentication/session endpoints remain
// available so users can sign in and inspect a paused workspace.
export const admit = mutation({
  args: { serverToken: v.string(), metrics: v.boolean() },
  handler: async (ctx, args) => {
    if (
      !process.env.SOFTBOX_CONNECTION_TOKEN ||
      args.serverToken !== process.env.SOFTBOX_CONNECTION_TOKEN
    )
      throw new Error("Server authentication required");
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Sign in to Softbox.");
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_owner", (q) => q.eq("ownerId", identity.subject))
      .unique();
    // Connection enrollment precedes provisioning. Use the ID setup will create
    // so the owner's request budget continues after their workspace exists.
    const budgetCtx = {
      ...ctx,
      workspaceId: workspace?.workspaceId ?? `workspace:${identity.subject}`,
    };
    await charge(budgetCtx, "apiRequests", 1, 240, MINUTE);
    await charge(
      budgetCtx,
      "apiRequests",
      1,
      OPERATIONAL_LIMITS.requestsPerDay,
      DAY,
    );
    if (args.metrics) await charge(budgetCtx, "metrics", 1, 12, MINUTE);
  },
});

export const fleet = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("machines")
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(100, args.paginationOpts.numItems),
      });
    return {
      ...result,
      page: result.page.map((m) => ({
        workspaceId: m.workspaceId,
        provider: m.provider,
        runnerVersion: m.runnerVersion,
        protocolVersion: m.protocolVersion,
        heartbeatAt: m.heartbeatAt,
        connectionStatus: m.connectionStatus,
        revoked: m.revokedAt !== undefined,
      })),
    };
  },
});
