import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { runtimeWorkspace } from "./ownership";
import { workspaceDb } from "./workspaceDb";

const identity = {
  token: v.string(),
  operation: v.string(),
  appId: v.string(),
};
async function inspect(
  ctx: any,
  args: { token: string; operation: string; appId: string },
) {
  const workspace = await runtimeWorkspace(ctx, args.token);
  if (
    process.env.SOFTBOX_ENVIRONMENT !== "staging" ||
    !args.operation.startsWith("deploy:app-update:") ||
    workspace.operation !== args.operation
  )
    throw new Error("Staging app-update lock required.");
  // Designated, non-personal staging fixtures only.
  if (!["app_c5056a44", "app_sqlitephase5"].includes(args.appId))
    throw new Error("Not a staging fixture.");
  const db = workspaceDb(ctx.db, workspace.workspaceId, workspace.machineId);
  const app = await db
    .query("apps")
    .withIndex("by_appId", (q: any) => q.eq("appId", args.appId))
    .unique();
  if (!app || app.workspaceId !== workspace.workspaceId)
    throw new Error("Fixture ownership mismatch.");
  const jobs = await ctx.db.query("jobs").collect();
  if (
    jobs.some(
      (j: any) =>
        j.workspaceId === workspace.workspaceId && j.status === "running",
    )
  )
    throw new Error("Wait for active jobs to finish.");
  const versions = await db
    .query("versions")
    .withIndex("by_appId_and_versionNumber", (q: any) =>
      q.eq("appId", args.appId),
    )
    .collect();
  const files = await db
    .query("appFiles")
    .withIndex("by_appId", (q: any) => q.eq("appId", args.appId))
    .collect();
  return {
    app,
    versions,
    files,
    nextVersion: Math.max(0, ...versions.map((v: any) => v.versionNumber)) + 1,
  };
}
export const snapshot = query({ args: identity, handler: inspect });
export const recordCandidate = mutation({
  args: {
    ...identity,
    versionNumber: v.number(),
    manifestUrl: v.string(),
    buildLog: v.string(),
    backendDigest: v.optional(v.string()),
    files: v.array(v.object({ path: v.string(), content: v.string() })),
  },
  handler: async (ctx, args) => {
    const before = await inspect(ctx, args);
    if (
      args.appId === "app_sqlitephase5" &&
      !/^[a-f0-9]{64}$/.test(args.backendDigest ?? "")
    )
      throw new Error("SQLite fixture requires an immutable backend digest.");
    if (args.appId === "app_c5056a44" && args.backendDigest)
      throw new Error("Snake remains a frontend-only fixture.");
    // Retry after a lost response is safe.
    const existing = before.versions.find(
      (v: any) => v.manifestUrl === args.manifestUrl,
    );
    if (existing) return existing._id;
    if (before.nextVersion !== args.versionNumber)
      throw new Error("Version changed during update.");
    const stateJson =
      before.app.currentStateJson ??
      before.versions.find((v: any) => v._id === before.app.activeVersionId)
        ?.stateJson;
    if (!stateJson) throw new Error("Fixture has no saved state.");
    const id = await ctx.db.insert("versions", {
      workspaceId: before.app.workspaceId,
      machineId: before.app.machineId,
      appId: args.appId,
      versionNumber: args.versionNumber,
      status: "ready",
      runtimeHealth: "pending",
      manifestUrl: args.manifestUrl,
      buildLog: args.buildLog,
      backendDigest: args.backendDigest,
      stateJson,
      createdAt: Date.now(),
    });
    for (const file of before.files) await ctx.db.delete(file._id);
    for (const file of args.files)
      await ctx.db.insert("appFiles", {
        workspaceId: before.app.workspaceId,
      machineId: before.app.machineId,
        appId: args.appId,
        ...file,
        updatedAt: Date.now(),
      });
    return id;
  },
});
