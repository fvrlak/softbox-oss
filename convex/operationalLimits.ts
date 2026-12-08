import { ConvexError } from "convex/values";
import {
  DAY,
  OPERATIONAL_LIMITS,
} from "../worker/src/shared/operationalLimits";

// All increments happen inside the caller's transaction. No process-local quota
// state: concurrent Vercel instances and runner retries share the same budget.
export async function charge(
  ctx: any,
  key: string,
  amount: number,
  limit: number,
  period: number,
  bucket = Math.floor(Date.now() / period) * period,
) {
  key = `${key}/${period === DAY ? "day" : "minute"}`;
  const db = ctx.operationalDb ?? ctx.db;
  const workspaceId = ctx.workspaceId ?? "local-development";
  const prior = await db
    .query("operationalUsage")
    .withIndex("by_workspace_key_bucket", (q: any) =>
      q.eq("workspaceId", workspaceId).eq("key", key).eq("bucket", bucket),
    )
    .unique();
  const value = (prior?.value ?? 0) + amount;
  if (value > limit)
    throw new ConvexError({
      code: "WORKSPACE_LIMIT",
      key,
      retryAt: bucket + period,
    });
  if (prior) await db.patch(prior._id, { value: Math.max(0, value) });
  else
    await db.insert("operationalUsage", {
      workspaceId,
      key,
      bucket,
      value: Math.max(0, value),
      expiresAt: bucket + OPERATIONAL_LIMITS.usageDays * DAY,
    });
  return bucket;
}
export function assertBytes(value: unknown, limit: number) {
  if (
    new TextEncoder().encode(
      typeof value === "string" ? value : JSON.stringify(value),
    ).byteLength > limit
  )
    throw new ConvexError("Payload exceeds workspace size limit.");
}

// Count the entire workspace even when the caller is a machine-scoped runner.
export async function workspaceJobs(ctx: any, status: string, limit: number) {
  const db = ctx.operationalDb ?? ctx.db;
  const query = ctx.workspaceId
    ? db
        .query("jobs")
        .withIndex("by_workspace_status", (q: any) =>
          q.eq("workspaceId", ctx.workspaceId).eq("status", status),
        )
    : db
        .query("jobs")
        .withIndex("by_status", (q: any) => q.eq("status", status));
  return query.take(limit);
}
