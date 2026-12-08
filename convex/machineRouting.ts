import { charge } from "./operationalLimits";
import { OPERATIONAL_LIMITS as LIMITS, MINUTE, DAY } from "../worker/src/shared/operationalLimits";
import { mutation, internalMutation } from "./_generated/server";
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { userWorkspace } from "./ownership";
import { authenticateMachine, assertHash, hashSecret } from "./machineAuth";
import { machineRoute } from "../worker/src/shared/machineRoute";

export const issue = mutation({
  args: {
    serverToken: v.string(),
    nonceHash: v.string(),
    path: v.string(),
    method: v.string(),
    bodyHash: v.string(),
  },
  handler: async (ctx, args) => {
    if (
      !process.env.SOFTBOX_CONNECTION_TOKEN ||
      args.serverToken !== process.env.SOFTBOX_CONNECTION_TOKEN
    )
      throw new Error("Server authentication required");
    const workspace = await userWorkspace(ctx);
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    if (
      !machine ||
      machine.revokedAt !== undefined ||
      machine.ownerId !== workspace.ownerId ||
      machine.workspaceId !== workspace.workspaceId ||
      !machine.credentialPublicKey
    )
      throw new Error("Paired machine unavailable");
    const route = machineRoute(args.path, args.method);
    assertHash(args.nonceHash);
    assertHash(args.bodyHash);
    if ("appId" in route) {
      const app = await ctx.db
        .query("apps")
        .withIndex("by_appId", (q) => q.eq("appId", route.appId!))
        .filter((q) => q.eq(q.field("workspaceId"), workspace.workspaceId))
        .unique();
      if (!app || app.machineId !== machine._id)
        throw new Error("App machine access denied");
      if ("versionId" in route) {
        const id = ctx.db.normalizeId("versions", route.versionId!);
        const version = id ? await ctx.db.get(id) : null;
        if (
          !version ||
          version.workspaceId !== workspace.workspaceId ||
          version.machineId !== machine._id ||
          version.appId !== app.appId ||
          version.status === "failed"
        )
          throw new Error("Version access denied");
      }
    }
    const budgetCtx = { ...ctx, workspaceId: workspace.workspaceId };
    await charge(budgetCtx, "requests", 1, LIMITS.requestsPerMinute, MINUTE);
    await charge(budgetCtx, "requests", 1, LIMITS.requestsPerDay, DAY);
    const trafficBucket = await charge(budgetCtx, "trafficBytes", LIMITS.responseBytes + LIMITS.requestBytes, LIMITS.trafficBytesPerDay, DAY);
    const expiresAt = Date.now() + 30_000;
    const id = await ctx.db.insert("machineRequests", {
      machineId: machine._id,
      workspaceId: workspace.workspaceId,
      nonceHash: args.nonceHash,
      bodyHash: args.bodyHash,
      path: args.path,
      method: args.method,
      expiresAt,
      trafficBucket,
    });
    await ctx.scheduler.runAfter(
      60_000,
      makeFunctionReference<"mutation">("machineRouting:cleanup") as any,
      { id },
    );
    return {
      id,
      expiresAt,
      machineId: machine._id,
      workspaceId: workspace.workspaceId,
      publicKey: machine.credentialPublicKey,
      fingerprint: machine.publicKeyFingerprint,
    };
  },
});
export const consume = mutation({
  args: {
    token: v.string(),
    id: v.id("machineRequests"),
    nonce: v.string(),
    path: v.string(),
    method: v.string(),
    bodyHash: v.string(),
  },
  handler: async (ctx, args) => {
    const { machine } = await authenticateMachine(ctx, args.token);
    const grant = await ctx.db.get(args.id);
    if (
      !grant ||
      grant.machineId !== machine._id ||
      grant.workspaceId !== machine.workspaceId ||
      grant.expiresAt <= Date.now() ||
      grant.consumedAt !== undefined ||
      grant.nonceHash !== (await hashSecret(args.nonce)) ||
      grant.path !== args.path ||
      grant.method !== args.method ||
      grant.bodyHash !== args.bodyHash
    )
      throw new Error("Machine request denied");
    await ctx.db.patch(grant._id, { consumedAt: Date.now() });
    return { machineId: machine._id, workspaceId: machine.workspaceId };
  },
});
export const cleanup = internalMutation({
  args: { id: v.id("machineRequests") },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

// Only the authenticated forwarding server can reconcile its reservation.
// Missing/failed reports retain the full charge, so outages cannot bypass limits.
export const settle = mutation({
  args: { serverToken: v.string(), id: v.id("machineRequests"), bytes: v.number(), failed: v.boolean() },
  handler: async (ctx, args) => {
    if (!process.env.SOFTBOX_CONNECTION_TOKEN || args.serverToken !== process.env.SOFTBOX_CONNECTION_TOKEN)
      throw new Error("Server authentication required");
    const workspace = await userWorkspace(ctx);
    const grant = await ctx.db.get(args.id);
    if (!grant || grant.workspaceId !== workspace.workspaceId) throw new Error("Request access denied");
    if (grant.settledAt !== undefined || grant.trafficBucket === undefined) return;
    if (!Number.isSafeInteger(args.bytes) || args.bytes < 0 || args.bytes > LIMITS.responseBytes + LIMITS.requestBytes)
      throw new Error("Invalid traffic size");
    const budgetCtx = { ...ctx, workspaceId: workspace.workspaceId };
    await charge(budgetCtx, "trafficBytes", args.bytes - LIMITS.responseBytes - LIMITS.requestBytes,
      LIMITS.trafficBytesPerDay, DAY, grant.trafficBucket);
    if (args.failed) await charge(budgetCtx, "proxyFailures", 1, Number.MAX_SAFE_INTEGER, DAY, grant.trafficBucket);
    await ctx.db.patch(grant._id, { settledAt: Date.now() });
  },
});
