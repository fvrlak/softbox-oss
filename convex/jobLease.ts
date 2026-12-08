import { charge } from "./operationalLimits";
import { DAY } from "../worker/src/shared/operationalLimits";
export const JOB_LEASE_MS = 60_000;

// Expired edits are interrupted, never returned to pending. Source may already
// have changed; recovery requires a new, explicit job after local reconciliation.
export async function assertJobLease(ctx: any, job: any, completed = false) {
  if (!job || (!ctx.machine && !job.claimId)) return;
  if (
    !ctx.claimId ||
    ctx.claimId !== job.claimId ||
    (job.status !== "running" && !(completed && job.status === "completed")) ||
    (job.status === "running" && job.leaseExpiresAt <= Date.now())
  )
    throw new Error(
      "Job lease lost. Work is interrupted; reload before recovery.",
    );
}

export async function interruptExpiredJob(ctx: any, job: any) {
  const now = Date.now();
  if (
    job.status !== "running" ||
    !job.leaseExpiresAt ||
    job.leaseExpiresAt > now
  )
    return false;
  await charge(ctx, "jobFailures", 1, Number.MAX_SAFE_INTEGER, DAY);
  const message =
    "Machine disconnected or runner stopped. The edit was interrupted. Source is retained; review it before submitting recovery. The active version is unchanged.";
  await ctx.db.patch(job._id, {
    status: "failed",
    interruptedAt: now,
    failureStage: "interrupted",
    buildError: message,
  });
  const app = await ctx.db
    .query("apps")
    .withIndex("by_appId", (q: any) => q.eq("appId", job.appId))
    .first();
  if (app)
    await ctx.db.patch(app._id, {
      interruptedJobId: job._id,
      lastBuildError: message,
    });
  const queued = await ctx.db
    .query("jobs")
    .withIndex("by_app_status", (q: any) => q.eq("appId", job.appId).eq("status", "pending"))
    .take(32);
  for (const pending of queued) {
    await ctx.db.patch(pending._id, {
      status: "failed",
      interruptedAt: now,
      failureStage: "interrupted",
      buildError:
        "Queued edit cancelled because the preceding edit was interrupted. Review recovery before resubmitting.",
    });
    if (pending.pipelineRunId)
      await ctx.db.patch(pending.pipelineRunId, {
        status: "failed",
        failureStage: "interrupted",
        failedAt: now,
        updatedAt: now,
      });
  }
  if (job.pipelineRunId)
  {
    const stages = await ctx.db.query("pipelineStages")
      .withIndex("by_runId_and_sortOrder", (q: any) => q.eq("runId", job.pipelineRunId))
      .collect();
    const stage = stages.filter((s: any) => s.status === "running")
      .sort((a: any, b: any) => b.sortOrder - a.sortOrder)[0];
    // The existing Repair control is attached to a failed stage. Keep the
    // interrupted run actionable even when its process cannot report failure.
    if (stage) await ctx.db.patch(stage._id, {
      status: "failed", detail: message, endedAt: now, updatedAt: now,
      durationMs: stage.startedAt ? now - stage.startedAt : 0,
    });
    else await ctx.db.insert("pipelineStages", {
      appId: job.appId, runId: job.pipelineRunId, key: "interrupted",
      label: "Interrupted", sortOrder: Math.max(0, ...stages.map((s: any) => s.sortOrder)) + 1,
      status: "failed", detail: message, startedAt: now, endedAt: now,
      updatedAt: now, durationMs: 0,
    });
    await ctx.db.patch(job.pipelineRunId, {
      status: "failed",
      failureStage: "interrupted",
      failedAt: now,
      updatedAt: now,
    });
  }
  return true;
}
