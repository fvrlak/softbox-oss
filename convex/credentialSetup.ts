import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { userWorkspace } from "./ownership";
import { authenticateMachine } from "./machineAuth";
import { keyFingerprint } from "../worker/src/shared/credentialEnvelope";
import { allowsAccountLogin } from "../worker/src/shared/harnessAuth";
import { MACHINE_OFFLINE_AFTER_MS } from "../worker/src/shared/machineProtocol";
async function activeMachine(ctx: any, optional = false) {
  const workspace = await userWorkspace(ctx);
  const machine = workspace.activeMachineId
    ? await ctx.db.get(workspace.activeMachineId)
    : null;
  if (optional && (!machine || machine.revokedAt !== undefined)) return null;
  if (
    !machine ||
    machine.revokedAt !== undefined ||
    machine.ownerId !== workspace.ownerId ||
    machine.workspaceId !== workspace.workspaceId
  )
    throw new Error("Pair a machine first.");
  return machine;
}
function envelope(value: string) {
  if (
    value.length > 24000 ||
    !/^[\w-]+\.[\w-]+\.[\w-]+\.[\w-]+\.[\w-]+$/.test(value)
  )
    throw new Error("Expected encrypted setup envelope.");
}
export const publishKey = mutation({
  args: { token: v.string(), publicKey: v.string() },
  handler: async (ctx, args) => {
    const { machine } = await authenticateMachine(ctx, args.token);
    if (args.publicKey.length > 1500) throw new Error("Invalid key.");
    const key = JSON.parse(args.publicKey);
    if (
      key.kty !== "RSA" ||
      key.e !== "AQAB" ||
      typeof key.n !== "string" ||
      key.n.length < 342 ||
      Object.keys(key).some((k) => !["kty", "n", "e"].includes(k)) ||
      (await keyFingerprint(key)) !== machine.publicKeyFingerprint
    )
      throw new Error("Encryption key does not match pairing fingerprint.");
    await ctx.db.patch(machine._id, { credentialPublicKey: args.publicKey });
  },
});
export const status = query({
  args: {},
  handler: async (ctx) => {
    const machine = await activeMachine(ctx, true);
    if (!machine) return null;
    const setup = await ctx.db
      .query(machine.provider === "vps" ? "vpsSetups" : "daytonaSetups")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", machine.workspaceId),
      )
      .unique();
    return {
      provider: machine.provider,
      allowAccountLogin: allowsAccountLogin(
        process.env.SOFTBOX_ENVIRONMENT,
        machine.ownerId,
      ),
      ready: Boolean(
        machine.credentialPublicKey &&
        machine.heartbeatAt &&
        Date.now() - machine.heartbeatAt < MACHINE_OFFLINE_AFTER_MS &&
        ["ready", "busy"].includes(machine.connectionStatus) &&
        machine.capabilities.appRequests,
      ),
      machineId: machine._id,
      workspaceId: machine.workspaceId,
      fingerprint: machine.publicKeyFingerprint,
      automaticallyVerified: Boolean(
        setup?.state === "ready" &&
        setup.machineId === machine._id &&
        setup.fingerprint === machine.publicKeyFingerprint,
      ),
      publicKey: machine.credentialPublicKey ?? null,
      connections: machine.connections,
      execution: (await userWorkspace(ctx)).execution ?? null,
      heartbeatAt: machine.heartbeatAt ?? null,
      runnerUpdate: machine.update,
    };
  },
});
export const begin = mutation({
  args: {
    fingerprint: v.string(),
    nonce: v.string(),
    action: v.optional(
      v.union(
        v.literal("api-key"),
        v.literal("device-login"),
        v.literal("disconnect"),
        v.literal("status"),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const machine = await activeMachine(ctx);
    if (
      args.action === "device-login" &&
      !allowsAccountLogin(process.env.SOFTBOX_ENVIRONMENT, machine.ownerId)
    )
      throw new Error(
        "Use a provider API key. Account login is available only to the staging operator.",
      );
    if (
      !machine.credentialPublicKey ||
      args.fingerprint !== machine.publicKeyFingerprint ||
      !/^[a-f0-9]{64}$/.test(args.nonce)
    )
      throw new Error("Verify your machine fingerprint first.");
    const old = await ctx.db
      .query("credentialSetups")
      .withIndex("by_machine_nonce", (q) =>
        q.eq("machineId", machine._id).eq("nonce", args.nonce),
      )
      .first();
    if (old) throw new Error("Setup nonce already used.");
    // Bound outstanding grants; remove expired ciphertext on the next owner request.
    for (const state of ["issued", "queued", "taken", "finished"] as const) {
      const grants = await ctx.db
        .query("credentialSetups")
        .withIndex("by_machine_state", (q) =>
          q.eq("machineId", machine._id).eq("state", state),
        )
        .take(21);
      if (grants.filter((g) => g.expiresAt > Date.now()).length >= 20)
        throw new Error("Too many setup requests.");
      for (const grant of grants)
        if (grant.expiresAt <= Date.now()) await ctx.db.delete(grant._id);
    }
    const expiresAt = Date.now() + 10 * 60_000;
    const grantId = await ctx.db.insert("credentialSetups", {
      ...(args.action ? { action: args.action } : {}),
      machineId: machine._id,
      workspaceId: machine.workspaceId,
      ownerId: machine.ownerId,
      nonce: args.nonce,
      expiresAt,
      state: "issued",
    });
    return {
      grantId,
      machineId: machine._id,
      workspaceId: machine.workspaceId,
      nonce: args.nonce,
      expiresAt,
    };
  },
});
export const submit = mutation({
  args: { grantId: v.id("credentialSetups"), envelope: v.string() },
  handler: async (ctx, args) => {
    const machine = await activeMachine(ctx);
    const grant = await ctx.db.get(args.grantId);
    if (
      !grant ||
      grant.machineId !== machine._id ||
      grant.state !== "issued" ||
      grant.expiresAt <= Date.now()
    )
      throw new Error("Setup grant unavailable.");
    envelope(args.envelope);
    await ctx.db.patch(grant._id, { state: "queued", envelope: args.envelope });
  },
});
export const take = mutation({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const { machine } = await authenticateMachine(ctx, args.token);
    const grants = await ctx.db
      .query("credentialSetups")
      .withIndex("by_machine_state", (q) =>
        q.eq("machineId", machine._id).eq("state", "queued"),
      )
      .take(20);
    for (const grant of grants) {
      if (grant.expiresAt <= Date.now()) {
        await ctx.db.delete(grant._id);
        continue;
      }
      await ctx.db.patch(grant._id, { state: "taken", envelope: undefined });
      return {
        ...grant,
        allowDeviceLogin: allowsAccountLogin(
          process.env.SOFTBOX_ENVIRONMENT,
          machine.ownerId,
        ),
      };
    }
    return null;
  },
});
export const finish = mutation({
  args: {
    token: v.string(),
    grantId: v.id("credentialSetups"),
    envelope: v.optional(v.string()),
    finished: v.optional(v.boolean()),
    failed: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { machine } = await authenticateMachine(ctx, args.token);
    const grant = await ctx.db.get(args.grantId);
    if (
      !grant ||
      grant.machineId !== machine._id ||
      grant.state !== "taken" ||
      grant.expiresAt <= Date.now()
    )
      throw new Error("Setup grant unavailable.");
    if (args.envelope) envelope(args.envelope);
    await ctx.db.patch(grant._id, {
      response: args.envelope,
      failed: args.failed,
      state: args.finished || args.failed ? "finished" : "taken",
    });
  },
});
export const result = query({
  args: { grantId: v.id("credentialSetups") },
  handler: async (ctx, args) => {
    const machine = await activeMachine(ctx);
    const grant = await ctx.db.get(args.grantId);
    if (
      !grant ||
      grant.machineId !== machine._id ||
      grant.expiresAt <= Date.now()
    )
      throw new Error("Setup grant unavailable.");
    return {
      state: grant.state,
      response: grant.response ?? null,
      failed: grant.failed ?? false,
    };
  },
});
