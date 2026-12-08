import { charge } from "./operationalLimits";
import { OPERATIONAL_LIMITS as LIMITS, MINUTE } from "../worker/src/shared/operationalLimits";
import { ConvexError, v } from "convex/values";
import { makeFunctionReference, paginationOptsValidator } from "convex/server";
import { mutation, query, internalMutation } from "./server";
import { hosted } from "./ownership";
import { ACTIVITY_CHUNK_SIZE } from "../worker/src/shared/agentActivity";
import { assertJobLease } from "./jobLease";

const kind = v.union(
  ...[
    "message",
    "command",
    "files",
    "tool",
    "search",
    "plan",
    "error",
    "response",
  ].map((value) => v.literal(value)),
);

export const record = mutation({
  args: {
    runId: v.id("pipelineRuns"),
    itemId: v.string(),
    kind,
    label: v.string(),
    sequence: v.number(),
    revision: v.optional(v.number()),
    status: v.union(
      v.literal("running"),
      v.literal("completed"),
      v.literal("failed"),
    ),
    detailChunks: v.number(),
    chunks: v.array(v.object({ part: v.number(), text: v.string() })),
  },
  handler: async (ctx: any, args: any) => {
    if (hosted() && !ctx.runtimeAuthorized)
      throw new ConvexError("Runtime access required.");
    const run = await ctx.db.get(args.runId);
    if (!run) return; // A deleted run must never be resurrected by a late event.
    await assertJobLease(ctx, await ctx.db.get(run.jobId), true);
    if (
      args.chunks.length > 8 ||
      args.label.length > 500 ||
      !Number.isSafeInteger(args.detailChunks) ||
      args.detailChunks < 0 || args.detailChunks > 32 ||
      args.itemId.length > 200 || !Number.isSafeInteger(args.sequence) ||
      args.sequence < 0 || args.sequence >= 512 ||
      (args.revision !== undefined && (!Number.isSafeInteger(args.revision) || args.revision < 0))
    )
      throw new ConvexError("Invalid activity update.");
    const prior = await ctx.db.query("agentActivities")
      .withIndex("by_run_item", (q: any) => q.eq("runId", args.runId).eq("itemId", args.itemId)).unique();
    if (!prior) {
      const sequenceOwner = await ctx.db.query("agentActivities")
        .withIndex("by_run_sequence", (q: any) => q.eq("runId", args.runId).eq("sequence", args.sequence)).first();
      if (sequenceOwner) throw new ConvexError("Activity sequence already assigned.");
    }
    // A delayed running snapshot must never regress a terminal activity.
    if (prior && (prior.sequence !== args.sequence || (prior.revision ?? 0) > (args.revision ?? 0) ||
        (prior.status !== "running" && args.status === "running"))) return;
    await charge(ctx, "progress", 1, LIMITS.progressPerMinute, MINUTE);
    const bytes = new TextEncoder().encode(JSON.stringify(args)).byteLength;
    await charge(ctx, "progressBytes", bytes, LIMITS.progressBytesPerMinute, MINUTE);
    let addedBytes = 0;
    for (const chunk of args.chunks) {
      if (
        !Number.isSafeInteger(chunk.part) ||
        chunk.part < 0 ||
        chunk.part >= args.detailChunks ||
        chunk.text.length > ACTIVITY_CHUNK_SIZE
      )
        throw new ConvexError("Invalid activity chunk.");
      const existing = await ctx.db
        .query("agentActivityChunks")
        .withIndex("by_run_item_part", (q: any) =>
          q
            .eq("runId", args.runId)
            .eq("itemId", args.itemId)
            .eq("part", chunk.part),
        )
        .unique();
      addedBytes += new TextEncoder().encode(chunk.text).byteLength - new TextEncoder().encode(existing?.text ?? "").byteLength;
      if (existing) await ctx.db.patch(existing._id, { text: chunk.text });
      else
        await ctx.db.insert("agentActivityChunks", {
          runId: args.runId,
          itemId: args.itemId,
          ...chunk,
        });
    }
    const activityBytes = (run.activityBytes ?? 0) + addedBytes;
    if (activityBytes > 8_000_000) throw new ConvexError("Run activity storage limit reached.");
    await ctx.db.patch(run._id, { activityBytes });
    const existing = await ctx.db
      .query("agentActivities")
      .withIndex("by_run_item", (q: any) =>
        q.eq("runId", args.runId).eq("itemId", args.itemId),
      )
      .unique();
    const { chunks, ...metadata } = args;
    const data = {
      ...metadata,
      sequence: existing?.sequence ?? args.sequence,
      updatedAt: Date.now(),
    };
    if (existing) await ctx.db.patch(existing._id, data);
    else await ctx.db.insert("agentActivities", data);
    if (!run.activityVersion)
      await ctx.db.patch(run._id, { activityVersion: 1 });
  },
});

export const list = query({
  args: {
    runId: v.id("pipelineRuns"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    if (!(await ctx.db.get(args.runId)))
      return { page: [], isDone: true, continueCursor: "" };
    return ctx.db
      .query("agentActivities")
      .withIndex("by_run_sequence", (q: any) => q.eq("runId", args.runId))
      .order("desc")
      .filter((q) => q.neq(q.field("kind"), "response"))
      .paginate({ ...args.paginationOpts, numItems: Math.min(50, args.paginationOpts.numItems) });
  },
});

export const detail = query({
  args: { runId: v.id("pipelineRuns"), itemId: v.string(), part: v.number() },
  handler: async (ctx, args) => {
    if (!(await ctx.db.get(args.runId))) return null;
    const item = await ctx.db
      .query("agentActivities")
      .withIndex("by_run_item", (q: any) =>
        q.eq("runId", args.runId).eq("itemId", args.itemId),
      )
      .unique();
    if (!item || args.part < 0 || args.part >= item.detailChunks) return null;
    return ctx.db
      .query("agentActivityChunks")
      .withIndex("by_run_item_part", (q: any) =>
        q
          .eq("runId", args.runId)
          .eq("itemId", args.itemId)
          .eq("part", args.part),
      )
      .unique();
  },
});

export const runs = query({
  args: { appId: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("pipelineRuns")
      .withIndex("by_appId_and_submittedAt", (q: any) =>
        q.eq("appId", args.appId),
      )
      .order("desc")
      .paginate({ ...args.paginationOpts, numItems: Math.min(50, args.paginationOpts.numItems) });
    const page = await Promise.all(
      result.page.map(async (run) => {
        const stage = await ctx.db
          .query("pipelineStages")
          .withIndex("by_runId_and_key", (q: any) =>
            q.eq("runId", run._id).eq("key", "agent"),
          )
          .first();
        const response = run.activityVersion
          ? await ctx.db
              .query("agentActivities")
              .withIndex("by_run_kind", (q: any) =>
                q.eq("runId", run._id).eq("kind", "response"),
              )
              .order("desc")
              .first()
          : null;
        return {
          response,
          id: run._id,
          prompt: run.prompt.split(
            /\n\nSelected (?:UI targets?|pixel regions?):/u,
          )[0],
          reply: !run.activityVersion ? (stage?.detail ?? "") : "",
          status: run.status,
          submittedAt: run.submittedAt,
          activityVersion: run.activityVersion,
          agentStatus: stage?.status,
          error:
            run.status === "failed"
              ? (run.failureStage ?? "Run failed")
              : undefined,
        };
      }),
    );
    return { ...result, page };
  },
});

const cleanupRef = makeFunctionReference<"mutation">("agentActivity:cleanup");
export async function scheduleActivityCleanup(ctx: any, runId: any) {
  await ctx.scheduler.runAfter(0, cleanupRef as any, { runId });
}

// Bounded background cleanup also handles runs containing megabytes of output.
export const cleanup = internalMutation({
  args: { runId: v.id("pipelineRuns") },
  handler: async (ctx, { runId }) => {
    if (await ctx.db.get(runId)) return;
    const chunks = await ctx.db
      .query("agentActivityChunks")
      .withIndex("by_run_item_part", (q: any) => q.eq("runId", runId))
      .take(32);
    for (const chunk of chunks) await ctx.db.delete(chunk._id);
    const items = await ctx.db
      .query("agentActivities")
      .withIndex("by_run_sequence", (q: any) => q.eq("runId", runId))
      .take(100);
    for (const item of items) await ctx.db.delete(item._id);
    if (chunks.length === 32 || items.length === 100)
      await scheduleActivityCleanup(ctx, runId);
  },
});
