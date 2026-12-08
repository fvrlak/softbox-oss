import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { userWorkspace } from "./ownership";
import { assertAccountActive } from "./accountResetGuard";

const provider = v.literal("daytona");
async function owner(ctx: any) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Sign in to Softbox.");
  await assertAccountActive(ctx, identity.subject);
  return identity.subject;
}
function server(token: string) {
  if (
    !process.env.SOFTBOX_CONNECTION_TOKEN ||
    token !== process.env.SOFTBOX_CONNECTION_TOKEN
  )
    throw new Error("Server authentication required.");
}
async function connection(ctx: any, ownerId: string, name: string) {
  return ctx.db
    .query("connections")
    .withIndex("by_owner_provider", (q: any) =>
      q.eq("ownerId", ownerId).eq("provider", name),
    )
    .unique();
}
async function audit(ctx: any, ownerId: string, action: string) {
  await ctx.db.insert("securityEvents", {
    ownerId,
    action,
    createdAt: Date.now(),
  });
}
export const status = query({
  args: {},
  handler: async (ctx) => {
    const ownerId = await owner(ctx);
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
      .unique();
    const machine = workspace?.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    return {
      openai: false,
      daytona: Boolean(await connection(ctx, ownerId, "daytona")),
      typesafe: Boolean(machine?.features?.includes("voice")),
      workspace: workspace ? { workspaceId: workspace.workspaceId } : null,
      onboardingRequired: workspace?.onboardingCompleted === false,
      machineProvider:
        machine && machine.revokedAt === undefined ? machine.provider : null,
    };
  },
});
// Only authenticated server handlers write envelopes, after provider validation.
export const save = mutation({
  args: { token: v.string(), provider, encryptedSecret: v.string() },
  handler: async (ctx, args) => {
    server(args.token);
    const ownerId = await owner(ctx);
    const old = await connection(ctx, ownerId, args.provider);
    const value = {
      ownerId,
      provider: args.provider,
      encryptedSecret: args.encryptedSecret,
      revision: (old?.revision ?? 0) + 1,
      updatedAt: Date.now(),
    };
    if (old) await ctx.db.replace(old._id, value);
    else await ctx.db.insert("connections", value);
    await audit(
      ctx,
      ownerId,
      `connection.${args.provider}.${old ? "replaced" : "created"}`,
    );
  },
});
export const disconnect = mutation({
  args: { provider },
  handler: async (ctx, args) => {
    const ownerId = await owner(ctx);
    const old = await connection(ctx, ownerId, args.provider);
    if (old) await ctx.db.delete(old._id);
    await audit(ctx, ownerId, `connection.${args.provider}.deleted`);
  },
});
export const serverConnection = query({
  args: { token: v.string(), provider },
  handler: async (ctx, args) => {
    server(args.token);
    const workspace = await userWorkspace(ctx);
    const item = await connection(ctx, workspace.ownerId, args.provider);
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    if (
      !machine ||
      machine.revokedAt !== undefined ||
      machine.workspaceId !== workspace.workspaceId ||
      machine.ownerId !== workspace.ownerId
    )
      throw new Error("Pair a machine first.");
    const { credentialHash: _hash, ...publicMachine } = machine;
    return {
      workspace,
      machine: publicMachine,
      encryptedSecret: item?.encryptedSecret ?? null,
    };
  },
});

// Key enrollment must work before a new owner has a workspace or machine.
export const infrastructureTarget = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    server(args.token);
    const ownerId = await owner(ctx);
    const workspace = await ctx.db.query("workspaces")
      .withIndex("by_owner", q => q.eq("ownerId", ownerId)).unique();
    const machine = workspace?.activeMachineId ? await ctx.db.get(workspace.activeMachineId) : null;
    return { sandboxId: machine?.provider === "daytona" && machine.revokedAt === undefined ? machine.providerRef : undefined };
  },
});
