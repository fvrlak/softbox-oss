import {
  query,
  mutation,
  internalQuery,
  internalMutation,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { QueryCtx, MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { assertHash } from "./machineAuth";
import { assertAccountActive } from "./accountResetGuard";

const refs = (internal as any).daytonaSetup;
const worker = (internal as any).daytonaProvision;
const identity = { id: v.id("daytonaSetups"), generation: v.number() };
const leased = { ...identity, lease: v.number() };
async function current(
  ctx: QueryCtx,
  args: { id: Id<"daytonaSetups">; generation: number; lease?: number },
) {
  const setup = await ctx.db.get(args.id);
  if (
    !setup ||
    setup.generation !== args.generation ||
    setup.state !== "running" ||
    (args.lease !== undefined &&
      (setup.lease !== args.lease || setup.leaseUntil < Date.now()))
  )
    throw new Error("Setup attempt expired.");
  return setup;
}

export const status = query({
  args: {},
  handler: async (ctx) => {
    const subject = (await ctx.auth.getUserIdentity())?.subject;
    if (!subject) throw new Error("Sign in to Softbox.");
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_owner", (q) => q.eq("ownerId", subject))
      .unique();
    if (!workspace) return null;
    const setup = await ctx.db
      .query("daytonaSetups")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .unique();
    return setup
      ? {
          state: setup.state,
          message: setup.message,
          sandboxId: setup.sandboxId,
        }
      : null;
  },
});

export const request = mutation({
  args: {},
  handler: async (ctx) => {
    const ownerId = (await ctx.auth.getUserIdentity())?.subject;
    if (!ownerId) throw new Error("Sign in to Softbox.");
    return startForOwner(ctx, ownerId);
  },
});
async function startForOwner(ctx: MutationCtx, ownerId: string) {
  await assertAccountActive(ctx, ownerId);
  const connection = await ctx.db
    .query("connections")
    .withIndex("by_owner_provider", (q) =>
      q.eq("ownerId", ownerId).eq("provider", "daytona"),
    )
    .unique();
  if (!connection) throw new Error("Connect your Daytona API key first.");
  let workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
    .unique();
  if (!workspace) {
    const id = await ctx.db.insert("workspaces", {
      onboardingCompleted: false,
      ownerId,
      workspaceId: `workspace:${ownerId}`,
      sandboxId: "",
      connectionRevision: 0,
    });
    workspace = (await ctx.db.get(id))!;
  }
  if (workspace.operation)
    throw new Error("Wait for the current machine operation to finish.");
  const vps = await ctx.db.query("vpsSetups").withIndex("by_workspace", q => q.eq("workspaceId", workspace!.workspaceId)).unique();
  if (vps?.state === "running") throw new Error("Wait for machine setup to finish.");
  const setup = await ctx.db
    .query("daytonaSetups")
    .withIndex("by_workspace", (q) =>
      q.eq("workspaceId", workspace!.workspaceId),
    )
    .unique();
  if (setup?.state === "running") return { accepted: true };
  const active = workspace.activeMachineId
    ? await ctx.db.get(workspace.activeMachineId)
    : null;
  if (
    active &&
    active.revokedAt === undefined &&
    active._id !== setup?.machineId &&
    !(
      setup?.phase === "pairing" &&
      active.providerRef === setup.sandboxId &&
      active.ownerId === ownerId
    )
  )
    throw new Error("This workspace already has a machine.");
  if (setup?.state === "ready" && active?.revokedAt === undefined && active)
    return { accepted: true };
  // A revoked setup cannot silently recover or adopt its old app/credential root.
  if (setup?.machineId && (!active || active.revokedAt !== undefined))
    throw new Error(
      "This machine was disconnected. Contact support to recover its apps before replacing it.",
    );
  const generation = (setup?.generation ?? 0) + 1;
  const values = {
    state: "running" as const,
    generation,
    leaseUntil: 0,
    startedAt: Date.now(),
    message: "Preparing your Daytona machine…",
  };
  const id =
    setup?._id ??
    (await ctx.db.insert("daytonaSetups", {
      ...values,
      ownerId,
      workspaceId: workspace.workspaceId,
      phase: "package",
      lease: 0,
    }));
  if (setup) await ctx.db.patch(id, values);
  await ctx.scheduler.runAfter(0, worker.run, { id, generation });
  return { accepted: true };
}

// Explicit staging cutover for the original developer account. The release
// coordinator keeps its machine identity, sandbox, fixtures and deployment lock.
// This is internal-only and refuses arbitrary users/workspaces or real app data.
export const claim = internalMutation({
  args: identity,
  handler: async (ctx, args) => {
    const setup = await ctx.db.get(args.id);
    if (
      !setup ||
      setup.generation !== args.generation ||
      setup.state !== "running" ||
      setup.leaseUntil > Date.now()
    )
      return null;
    if (Date.now() - setup.startedAt > 30 * 60_000) {
      await ctx.db.patch(setup._id, {
        state: "error",
        message:
          "Setup took too long. Retry to continue with the same machine.",
      });
      return null;
    }
    const lease = setup.lease + 1;
    await ctx.db.patch(setup._id, { lease, leaseUntil: Date.now() + 240_000 });
    await ctx.scheduler.runAfter(240_000, refs.timedOut, { ...args, lease });
    return { ...setup, lease };
  },
});
export const timedOut = internalMutation({
  args: leased,
  handler: async (ctx, args) => {
    const setup = await ctx.db.get(args.id);
    if (
      setup?.state === "running" &&
      setup.generation === args.generation &&
      setup.lease === args.lease &&
      setup.leaseUntil
    ) {
      await ctx.db.patch(setup._id, {
        state: "error",
        leaseUntil: 0,
        message:
          "The setup connection timed out. Retry to continue with the same machine.",
      });
    }
  },
});
export const context = internalQuery({
  args: leased,
  handler: async (ctx, args) => {
    const setup = await current(ctx, args);
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", setup.workspaceId))
      .unique();
    if (
      !workspace ||
      workspace.ownerId !== setup.ownerId ||
      workspace.operation
    )
      throw new Error("Workspace unavailable.");
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    if (
      machine &&
      machine.revokedAt === undefined &&
      machine._id !== setup.machineId &&
      !(
        setup.phase === "pairing" &&
        machine.providerRef === setup.sandboxId &&
        machine.ownerId === setup.ownerId
      )
    )
      throw new Error("Another machine was paired during setup.");
    if (setup.machineId && machine?.revokedAt !== undefined)
      throw new Error("Machine disconnected.");
    const connection = await ctx.db
      .query("connections")
      .withIndex("by_owner_provider", (q) =>
        q.eq("ownerId", setup.ownerId).eq("provider", "daytona"),
      )
      .unique();
    if (!connection) throw new Error("Daytona connection removed.");
    return { setup, encryptedSecret: connection.encryptedSecret, machine };
  },
});
export const advance = internalMutation({
  args: {
    ...leased,
    phase: v.string(),
    message: v.string(),
    sandboxId: v.optional(v.string()),
    packageId: v.optional(v.id("_storage")),
    packageHash: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
  },
  handler: async (ctx, { id, generation, lease, ...patch }) => {
    await current(ctx, { id, generation, lease });
    await ctx.db.patch(id, {
      ...Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      ),
      leaseUntil: 0,
    });
    await ctx.scheduler.runAfter(5000, worker.run, { id, generation });
  },
});
export const approve = internalMutation({
  args: { ...leased, codeHash: v.string(), fingerprint: v.string() },
  handler: async (ctx, args) => {
    const setup = await current(ctx, args);
    if (setup.phase !== "pairing" || !setup.sandboxId)
      throw new Error("Machine not ready for pairing.");
    assertHash(args.codeHash);
    assertHash(args.fingerprint);
    await ctx.db.patch(setup._id, { fingerprint: args.fingerprint });
    const existing = await ctx.db
      .query("machinePairings")
      .withIndex("by_code", (q) => q.eq("codeHash", args.codeHash))
      .unique();
    if (existing) {
      if (
        existing.workspaceId !== setup.workspaceId ||
        existing.ownerId !== setup.ownerId ||
        existing.publicKeyFingerprint !== args.fingerprint ||
        existing.providerRef !== setup.sandboxId ||
        existing.consumedAt !== undefined ||
        existing.expiresAt <= Date.now()
      )
        throw new Error("Pairing unavailable.");
      return;
    }
    await ctx.db.insert("machinePairings", {
      workspaceId: setup.workspaceId,
      ownerId: setup.ownerId,
      provider: "daytona",
      providerRef: setup.sandboxId,
      codeHash: args.codeHash,
      publicKeyFingerprint: args.fingerprint,
      createdAt: Date.now(),
      expiresAt: Date.now() + 600_000,
    });
  },
});
export const finish = internalMutation({
  args: { ...leased, error: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const setup = await current(ctx, args);
    if (!args.error) {
      const workspace = await ctx.db
        .query("workspaces")
        .withIndex("by_workspace", (q) =>
          q.eq("workspaceId", setup.workspaceId),
        )
        .unique();
      const machine = setup.machineId
        ? await ctx.db.get(setup.machineId)
        : null;
      if (
        !machine ||
        workspace?.activeMachineId !== machine._id ||
        machine.revokedAt !== undefined ||
        !machine.capabilities.appRequests ||
        !machine.capabilities.jobs ||
        !machine.credentialPublicKey ||
        !machine.heartbeatAt ||
        Date.now() - machine.heartbeatAt > 90000
      )
        throw new Error("Runner not ready.");
    }
    await ctx.db.patch(args.id, {
      state: args.error ? "error" : "ready",
      leaseUntil: 0,
      message:
        args.error ??
        "Your machine is ready. Connect a harness to start editing.",
    });
  },
});
