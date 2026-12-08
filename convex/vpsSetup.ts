import {
  query,
  mutation,
  internalQuery,
  internalMutation,
} from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { assertHash } from "./machineAuth";
import { assertAccountActive } from "./accountResetGuard";

const refs = (internal as any).vpsSetup;
const worker = (internal as any).vpsProvision;
const identity = { id: v.id("vpsSetups"), generation: v.number() };
const leased = { ...identity, lease: v.number() };
const lifetime = 45 * 60_000;
async function current(
  ctx: QueryCtx,
  args: { id: Id<"vpsSetups">; generation: number; lease?: number },
) {
  const setup = await ctx.db.get(args.id);
  if (
    !setup ||
    setup.state !== "running" ||
    setup.generation !== args.generation ||
    setup.startedAt + lifetime <= Date.now() ||
    (args.lease !== undefined &&
      (setup.lease !== args.lease || setup.leaseUntil <= Date.now()))
  )
    throw new Error("Setup attempt expired.");
  return setup;
}
async function workspaceFor(ctx: QueryCtx, ownerId: string) {
  return ctx.db
    .query("workspaces")
    .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
    .unique();
}
async function owner(ctx: QueryCtx) {
  const subject = (await ctx.auth.getUserIdentity())?.subject;
  if (!subject) throw new Error("Sign in to Softbox.");
  return subject;
}
export const status = query({
  args: {},
  handler: async (ctx) => {
    const workspace = await workspaceFor(ctx, await owner(ctx));
    if (!workspace) return null;
    const setup = await ctx.db
      .query("vpsSetups")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .unique();
    if (setup?.state === "ready") {
      const machine = setup.machineId
        ? await ctx.db.get(setup.machineId)
        : null;
      if (
        !machine ||
        machine.revokedAt !== undefined ||
        workspace.activeMachineId !== machine._id
      )
        return null;
    }
    return setup
      ? {
          state: setup.state,
          message: setup.message,
          host: setup.host,
          port: setup.port,
          username: setup.username,
          machineId: setup.machineId ?? null,
        }
      : null;
  },
});

// The authenticated HTTP handler encrypts SSH material before it crosses the
// Convex boundary. Plaintext credentials never enter mutation/action arguments.
export const request = mutation({
  args: {
    token: v.string(),
    host: v.string(),
    port: v.number(),
    username: v.string(),
    endpoint: v.string(),
    installation: v.string(),
    encryptedSecret: v.string(),
  },
  handler: async (ctx, args) => {
    if (
      !process.env.SOFTBOX_CONNECTION_TOKEN ||
      args.token !== process.env.SOFTBOX_CONNECTION_TOKEN
    )
      throw new Error("Server authentication required.");
    const ownerId = await owner(ctx);
    await assertAccountActive(ctx, ownerId);
    if (
      !/^[a-f0-9]{32}$/.test(args.installation) ||
      args.encryptedSecret.length > 30000 ||
      !args.encryptedSecret.startsWith("v1.") ||
      !/^\d{1,3}(\.\d{1,3}){3}$/.test(args.host) ||
      args.endpoint !== `https://${args.host.replaceAll(".", "-")}.sslip.io`
    )
      throw new Error("Invalid setup request.");
    let workspace = await workspaceFor(ctx, ownerId);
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
      throw new Error("Wait for the machine operation to finish.");
    const daytona = await ctx.db
      .query("daytonaSetups")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace!.workspaceId),
      )
      .unique();
    if (daytona?.state === "running")
      throw new Error("Wait for machine setup to finish.");
    const old = await ctx.db
      .query("vpsSetups")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace!.workspaceId),
      )
      .unique();
    if (old?.state === "running") return { accepted: true };
    const active = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    const own =
      active &&
      active.revokedAt === undefined &&
      old &&
      (old.machineId === active._id ||
        (old.phase === "pairing" &&
          old.fingerprint === active.publicKeyFingerprint &&
          old.endpoint === active.endpoint));
    if (active && active.revokedAt === undefined && !own)
      throw new Error(
        "Disconnect the current machine before connecting another.",
      );
    if (own && old.state === "ready") return { accepted: true };
    const reset =
      !old ||
      (!old.hostKey && old.phase === "package") ||
      (old.machineId && active?.revokedAt !== undefined);
    if (!reset && (old.host !== args.host || old.port !== args.port))
      throw new Error("Retry with the same server address and SSH port.");
    if (old && Date.now() - old.startedAt < 10000)
      throw new Error("Wait a few seconds before retrying.");
    const generation = (old?.generation ?? 0) + 1;
    const value = {
      ...(reset
        ? {
            workspaceId: workspace.workspaceId,
            ownerId,
            phase: "package",
            installation: args.installation,
            lease: 0,
          }
        : old),
      host: args.host,
      port: args.port,
      username: args.username,
      endpoint: args.endpoint,
      encryptedSecret: args.encryptedSecret,
      generation,
      leaseUntil: 0,
      startedAt: Date.now(),
      checkingAt: undefined,
      state: "running" as const,
      message: "Connecting to your server…",
    };
    // Avoid carrying Convex metadata through replacement.
    const {
      _id: _id,
      _creationTime: _creationTime,
      ...record
    } = value as typeof value & { _id?: string; _creationTime?: number };
    const id = old?._id ?? (await ctx.db.insert("vpsSetups", record));
    if (old) await ctx.db.replace(old._id, record);
    await ctx.scheduler.runAfter(0, worker.run, { id, generation });
    await ctx.scheduler.runAfter(lifetime, refs.expire, { id, generation });
    return { accepted: true };
  },
});

async function fail(ctx: MutationCtx, setup: any, message: string) {
  await ctx.db.patch(setup._id, {
    state: "error",
    message,
    leaseUntil: 0,
    encryptedSecret: undefined,
  });
  // A delayed remote pair-finish must not redeem an abandoned invitation.
  for (const pairing of await ctx.db
    .query("machinePairings")
    .withIndex("by_workspace", (q) => q.eq("workspaceId", setup.workspaceId))
    .collect()) {
    if (pairing.consumedAt === undefined)
      await ctx.db.patch(pairing._id, { consumedAt: Date.now() });
  }
}
export const expire = internalMutation({
  args: identity,
  handler: async (ctx, args) => {
    const setup = await ctx.db.get(args.id);
    if (setup?.generation === args.generation && setup.state === "running")
      await fail(
        ctx,
        setup,
        "Setup timed out. Re-enter your SSH credentials to retry.",
      );
  },
});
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
    if (setup.startedAt + lifetime <= Date.now()) {
      await fail(
        ctx,
        setup,
        "Setup timed out. Re-enter your SSH credentials to retry.",
      );
      return null;
    }
    const lease = setup.lease + 1;
    await ctx.db.patch(setup._id, { lease, leaseUntil: Date.now() + 240000 });
    await ctx.scheduler.runAfter(240000, refs.timedOut, { ...args, lease });
    return { ...setup, lease };
  },
});
export const timedOut = internalMutation({
  args: leased,
  handler: async (ctx, args) => {
    const setup = await ctx.db.get(args.id);
    if (
      setup?.generation === args.generation &&
      setup.state === "running" &&
      setup.lease === args.lease &&
      setup.leaseUntil
    )
      await fail(
        ctx,
        setup,
        "The server connection timed out. Re-enter your SSH credentials to retry.",
      );
  },
});
export const context = internalQuery({
  args: leased,
  handler: async (ctx, args) => {
    const setup = await current(ctx, args);
    const workspace = await workspaceFor(ctx, setup.ownerId);
    if (
      !workspace ||
      workspace.workspaceId !== setup.workspaceId ||
      workspace.operation
    )
      throw new Error("Workspace unavailable.");
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    if (
      setup.machineId &&
      (machine?._id !== setup.machineId || machine.revokedAt !== undefined)
    )
      throw new Error("Machine disconnected.");
    if (
      machine &&
      machine.revokedAt === undefined &&
      machine._id !== setup.machineId &&
      !(
        setup.phase === "pairing" &&
        machine.endpoint === setup.endpoint &&
        machine.publicKeyFingerprint === setup.fingerprint
      )
    )
      throw new Error("Another machine was paired.");
    return { setup, machine };
  },
});
export const healthGrant = internalMutation({
  args: { ...leased, nonceHash: v.string(), bodyHash: v.string() },
  handler: async (ctx, args) => {
    const setup = await current(ctx, args);
    const workspace = await workspaceFor(ctx, setup.ownerId);
    const machine = setup.machineId ? await ctx.db.get(setup.machineId) : null;
    if (
      setup.phase !== "checking" ||
      !machine ||
      workspace?.activeMachineId !== machine._id ||
      machine.revokedAt !== undefined ||
      machine.publicKeyFingerprint !== setup.fingerprint
    )
      throw new Error("Paired machine unavailable.");
    assertHash(args.nonceHash);
    assertHash(args.bodyHash);
    const expiresAt = Date.now() + 30000;
    const id = await ctx.db.insert("machineRequests", {
      machineId: machine._id,
      workspaceId: setup.workspaceId,
      nonceHash: args.nonceHash,
      bodyHash: args.bodyHash,
      path: "/healthz",
      method: "GET",
      expiresAt,
    });
    await ctx.scheduler.runAfter(
      60000,
      (internal as any).machineRouting.cleanup,
      { id },
    );
    return {
      id,
      expiresAt,
      machineId: machine._id,
      workspaceId: setup.workspaceId,
    };
  },
});
export const cancel = mutation({
  args: {},
  handler: async (ctx) => {
    const workspace = await workspaceFor(ctx, await owner(ctx));
    if (!workspace) return;
    const setup = await ctx.db
      .query("vpsSetups")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .unique();
    if (setup?.state === "running")
      await fail(
        ctx,
        setup,
        "Setup stopped and SSH credentials deleted. Installation already started on the server may finish; reconnect to resume.",
      );
  },
});
export const advance = internalMutation({
  args: {
    ...leased,
    phase: v.string(),
    message: v.string(),
    hostKey: v.optional(v.string()),
    packageId: v.optional(v.id("_storage")),
    packageHash: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
  },
  handler: async (ctx, { id, generation, lease, ...patch }) => {
    const setup = await current(ctx, { id, generation, lease });
    if (patch.hostKey && setup.hostKey && setup.hostKey !== patch.hostKey)
      throw new Error("SSH host key changed.");
    await ctx.db.patch(id, {
      ...Object.fromEntries(
        Object.entries(patch).filter(([, v]) => v !== undefined),
      ),
      leaseUntil: 0,
      ...(patch.phase === "checking" && !setup.checkingAt
        ? { checkingAt: Date.now() }
        : {}),
    });
    await ctx.scheduler.runAfter(5000, worker.run, { id, generation });
  },
});
export const approve = internalMutation({
  args: { ...leased, codeHash: v.string(), fingerprint: v.string() },
  handler: async (ctx, args) => {
    const setup = await current(ctx, args);
    if (setup.phase !== "pairing" || !setup.hostKey)
      throw new Error("Machine not ready for pairing.");
    assertHash(args.codeHash);
    assertHash(args.fingerprint);
    if (setup.fingerprint && setup.fingerprint !== args.fingerprint)
      throw new Error("Machine identity changed.");
    await ctx.db.patch(setup._id, { fingerprint: args.fingerprint });
    const old = await ctx.db
      .query("machinePairings")
      .withIndex("by_code", (q) => q.eq("codeHash", args.codeHash))
      .unique();
    if (old) {
      if (
        old.workspaceId !== setup.workspaceId ||
        old.ownerId !== setup.ownerId ||
        old.endpoint !== setup.endpoint ||
        old.publicKeyFingerprint !== args.fingerprint ||
        old.consumedAt !== undefined ||
        old.expiresAt <= Date.now()
      )
        throw new Error("Pairing unavailable.");
      return;
    }
    for (const prior of await ctx.db
      .query("machinePairings")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", setup.workspaceId))
      .collect())
      if (prior.consumedAt === undefined)
        await ctx.db.patch(prior._id, { consumedAt: Date.now() });
    await ctx.db.insert("machinePairings", {
      workspaceId: setup.workspaceId,
      ownerId: setup.ownerId,
      provider: "vps",
      endpoint: setup.endpoint,
      codeHash: args.codeHash,
      publicKeyFingerprint: args.fingerprint,
      createdAt: Date.now(),
      expiresAt: Date.now() + 600000,
    });
  },
});
export const finish = internalMutation({
  args: { ...leased, error: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const setup = await current(ctx, args);
    if (args.error) return fail(ctx, setup, args.error);
    const machine = setup.machineId ? await ctx.db.get(setup.machineId) : null;
    const workspace = await workspaceFor(ctx, setup.ownerId);
    if (
      !machine ||
      workspace?.activeMachineId !== machine._id ||
      machine.revokedAt !== undefined ||
      machine.endpoint !== setup.endpoint ||
      machine.publicKeyFingerprint !== setup.fingerprint ||
      machine.connectionStatus !== "ready" ||
      !machine.credentialPublicKey ||
      !machine.capabilities.jobs ||
      !machine.capabilities.appRequests ||
      !machine.heartbeatAt ||
      Date.now() - machine.heartbeatAt > 90000
    )
      throw new Error("Runner not ready.");
    await ctx.db.patch(setup._id, {
      state: "ready",
      leaseUntil: 0,
      encryptedSecret: undefined,
      message: "Your VPS is ready. Connect an AI tool to start editing.",
    });
  },
});
