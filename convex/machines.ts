import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { userWorkspace } from "./ownership";
import { assertAccountActive } from "./accountResetGuard";
import {
  assertHash,
  authenticateMachine,
  authenticateRunner,
  hashSecret,
} from "./machineAuth";
import {
  capabilities,
  features,
  resources,
  connections,
  execution,
  runnerIdentity,
  updateStatus,
} from "./machineValidators";
import {
  assertExecutionAvailable,
  assertProtocol,
  MACHINE_OFFLINE_AFTER_MS,
  PAIRING_TTL_MS,
} from "../worker/src/shared/machineProtocol";

// Owner identity comes exclusively from the verified WorkOS JWT. There is no
// first-login adoption of existing records and no operator-supplied owner ID.
export const provision = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Sign in to Softbox.");
    await assertAccountActive(ctx, identity.subject);
    const existing = await ctx.db
      .query("workspaces")
      .withIndex("by_owner", (q) => q.eq("ownerId", identity.subject))
      .unique();
    if (existing) return existing.workspaceId;
    const workspaceId = `workspace:${identity.subject}`;
    await ctx.db.insert("workspaces", {
      onboardingCompleted: false,
      workspaceId,
      ownerId: identity.subject,
      sandboxId: "",
      connectionRevision: 0,
    });
    return workspaceId;
  },
});
export const beginPairing = mutation({
  args: {
    codeHash: v.string(),
    publicKeyFingerprint: v.string(),
    provider: v.union(v.literal("daytona"), v.literal("vps")),
    providerRef: v.optional(v.string()),
    endpoint: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const workspace = await userWorkspace(ctx);
    const setup = await ctx.db
      .query("daytonaSetups")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .unique();
    if (setup?.state === "running")
      throw new Error("Wait for machine setup to finish.");
    const vps = await ctx.db
      .query("vpsSetups")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .unique();
    if (vps?.state === "running")
      throw new Error("Wait for machine setup to finish.");
    assertHash(args.codeHash);
    assertHash(args.publicKeyFingerprint);
    if (workspace.activeMachineId) {
      const machine = await ctx.db.get(workspace.activeMachineId);
      if (machine && machine.revokedAt === undefined)
        throw new Error("Revoke the active machine before pairing another.");
    }
    if (workspace.operation)
      throw new Error("Wait for the workspace operation to finish.");
    if (args.provider === "daytona") {
      if (!args.providerRef?.trim() || args.endpoint)
        throw new Error("Daytona requires a provider reference only.");
    } else {
      if (!args.endpoint || args.providerRef)
        throw new Error("VPS requires an HTTPS endpoint only.");
      const url = new URL(args.endpoint);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/"
      )
        throw new Error("Expected an HTTPS origin.");
      // Registration alone does not authorize routing. Phase 4 verifies endpoint possession and DNS on connection.
    }
    if (
      await ctx.db
        .query("machinePairings")
        .withIndex("by_code", (q) => q.eq("codeHash", args.codeHash))
        .first()
    )
      throw new Error("Pairing code already used.");
    // A fresh invitation invalidates all previous invitations for this workspace.
    for (const old of await ctx.db
      .query("machinePairings")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .collect()) {
      if (old.consumedAt === undefined)
        await ctx.db.patch(old._id, { consumedAt: Date.now() });
    }
    const expiresAt = Date.now() + PAIRING_TTL_MS;
    await ctx.db.insert("machinePairings", {
      ...args,
      workspaceId: workspace.workspaceId,
      ownerId: workspace.ownerId,
      expiresAt,
      createdAt: Date.now(),
    });
    return { expiresAt };
  },
});
export const redeemPairing = mutation({
  args: {
    code: v.string(),
    expectedOwnerId: v.optional(v.string()),
    credentialHash: v.string(),
    publicKeyFingerprint: v.string(),
    runnerVersion: v.string(),
    protocolVersion: v.number(),
  },
  handler: async (ctx, args) => {
    assertProtocol(args.protocolVersion);
    assertHash(args.credentialHash);
    if (
      !/^[a-f0-9]{64}$/.test(args.code) ||
      !args.runnerVersion.trim() ||
      args.runnerVersion.length > 100
    )
      throw new Error("Invalid pairing request.");
    const codeHash = await hashSecret(args.code);
    const pairing = await ctx.db
      .query("machinePairings")
      .withIndex("by_code", (q) => q.eq("codeHash", codeHash))
      .unique();
    if (
      !pairing ||
      pairing.consumedAt !== undefined ||
      pairing.expiresAt <= Date.now()
    )
      throw new Error("Pairing code expired or already used.");
    if (args.expectedOwnerId && pairing.ownerId !== args.expectedOwnerId)
      throw new Error("Pairing owner mismatch.");
    if (pairing.publicKeyFingerprint !== args.publicKeyFingerprint)
      throw new Error("Machine key fingerprint mismatch.");
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", pairing.workspaceId),
      )
      .unique();
    if (
      !workspace ||
      workspace.ownerId !== pairing.ownerId ||
      workspace.operation
    )
      throw new Error("Pairing owner unavailable.");
    if (
      workspace.activeMachineId &&
      (await ctx.db.get(workspace.activeMachineId))?.revokedAt === undefined
    )
      throw new Error("Workspace already has an active machine.");
    if (
      await ctx.db
        .query("machineCredentialHistory")
        .withIndex("by_credential", (q) =>
          q.eq("credentialHash", args.credentialHash),
        )
        .first()
    )
      throw new Error("Credential already used.");
    const machineId = await ctx.db.insert("machines", {
      workspaceId: workspace.workspaceId,
      ownerId: workspace.ownerId,
      provider: pairing.provider,
      providerRef: pairing.providerRef,
      endpoint: pairing.endpoint,
      publicKeyFingerprint: pairing.publicKeyFingerprint,
      runnerVersion: args.runnerVersion,
      protocolVersion: args.protocolVersion,
      credentialHash: args.credentialHash,
      credentialRevision: 1,
      capabilities: {
        jobs: false,
        appRequests: false,
        metrics: false,
        lifecycle: [],
      },
      connections: [],
      connectionStatus: "paired",
      update: { state: "current" },
      createdAt: Date.now(),
    });
    await ctx.db.insert("machineCredentialHistory", {
      machineId,
      credentialHash: args.credentialHash,
      createdAt: Date.now(),
    });
    await ctx.db.patch(pairing._id, { consumedAt: Date.now(), machineId });
    await ctx.db.patch(workspace._id, {
      activeMachineId: machineId,
      execution: undefined,
      sandboxId: pairing.providerRef ?? "",
    });
    await ctx.db.insert("securityEvents", {
      ownerId: workspace.ownerId,
      workspaceId: workspace.workspaceId,
      machineId,
      action: "machine.paired",
      createdAt: Date.now(),
    });
    return {
      machineId,
      workspaceId: workspace.workspaceId,
      protocolVersion: args.protocolVersion,
    };
  },
});
export const heartbeat = mutation({
  args: {
    ...runnerIdentity,
    runnerVersion: v.string(),
    capabilities,
    features: v.optional(features),
    resources: v.optional(resources),
    connections,
    status: v.union(v.literal("ready"), v.literal("busy"), v.literal("error")),
    update: updateStatus,
  },
  handler: async (ctx, args) => {
    const { machine } = await authenticateRunner(ctx, args);
    if (
      !args.runnerVersion.trim() ||
      args.runnerVersion.length > 100 ||
      args.connections.length > 600
    )
      throw new Error("Invalid machine health.");
    for (const c of args.connections) {
      if (
        !c.model.trim() ||
        c.model.length > 200 ||
        !Number.isSafeInteger(c.connectionRevision) ||
        c.connectionRevision < 1
      )
        throw new Error("Invalid harness connection.");
      const old = machine.connections.filter(
        (previous) => previous.harness === c.harness,
      );
      if (
        old.some(
          (previous) => previous.connectionRevision > c.connectionRevision,
        )
      )
        throw new Error("Connection revision cannot go backwards.");
    }
    // Retain a disabled high-water mark for disconnected harnesses. Omitting a
    // harness must not make an old connection revision valid on reconnect.
    const reportedConnections = [...args.connections];
    for (const harness of ["codex", "claude-code", "opencode"] as const) {
      if (
        reportedConnections.some((connection) => connection.harness === harness)
      )
        continue;
      const last = machine.connections
        .filter((connection) => connection.harness === harness)
        .sort((a, b) => b.connectionRevision - a.connectionRevision)[0];
      if (last) reportedConnections.push({ ...last, ready: false });
    }
    await ctx.db.patch(machine._id, {
      runnerVersion: args.runnerVersion,
      capabilities: args.capabilities,
      features: args.features,
      resources: args.resources,
      connections: reportedConnections,
      connectionStatus: args.status,
      // A delayed heartbeat cannot erase a newer owner choice.
      update:
        machine.updateRequest &&
        args.update.revision !== machine.updateRequest.revision
          ? machine.update
          : machine.activationRevision !== undefined &&
              !["current", "failed"].includes(args.update.state)
            ? { ...args.update, state: "updating" as const }
            : args.update,
      activationRevision:
        args.update.revision === machine.activationRevision &&
        ["current", "failed"].includes(args.update.state)
          ? undefined
          : machine.activationRevision,
      heartbeatAt: Date.now(),
    });
    return {
      protocolVersion: machine.protocolVersion,
      credentialRevision: machine.credentialRevision,
    };
  },
});
export const rotateCredential = mutation({
  args: { ...runnerIdentity, nextCredentialHash: v.string() },
  handler: async (ctx, args) => {
    const { machine } = await authenticateRunner(ctx, args);
    assertHash(args.nextCredentialHash);
    if (
      await ctx.db
        .query("machineCredentialHistory")
        .withIndex("by_credential", (q) =>
          q.eq("credentialHash", args.nextCredentialHash),
        )
        .first()
    )
      throw new Error("Credential already used.");
    await ctx.db.insert("machineCredentialHistory", {
      machineId: machine._id,
      credentialHash: args.nextCredentialHash,
      createdAt: Date.now(),
    });
    await ctx.db.patch(machine._id, {
      credentialHash: args.nextCredentialHash,
      credentialRevision: machine.credentialRevision + 1,
    });
    return { credentialRevision: machine.credentialRevision + 1 };
  },
});
export const revoke = mutation({
  args: { machineId: v.id("machines") },
  handler: async (ctx, args) => {
    const workspace = await userWorkspace(ctx);
    const machine = await ctx.db.get(args.machineId);
    if (
      !machine ||
      machine.workspaceId !== workspace.workspaceId ||
      machine.ownerId !== workspace.ownerId
    )
      throw new Error("Machine access denied.");
    if (machine.revokedAt !== undefined) return;
    await ctx.db.patch(machine._id, {
      revokedAt: Date.now(),
      connectionStatus: "revoked",
    });
    await ctx.db.patch(workspace._id, { execution: undefined });
    await ctx.db.insert("securityEvents", {
      ownerId: workspace.ownerId,
      workspaceId: workspace.workspaceId,
      machineId: machine._id,
      action: "machine.revoked",
      createdAt: Date.now(),
    });
  },
});
export const selectExecution = mutation({
  args: {
    machineId: v.id("machines"),
    execution,
    expectedExecution: v.optional(v.union(execution, v.null())),
  },
  handler: async (ctx, args) => {
    const workspace = await userWorkspace(ctx);
    const machine = await ctx.db.get(args.machineId);
    if (
      !machine ||
      workspace.activeMachineId !== machine._id ||
      machine.workspaceId !== workspace.workspaceId ||
      machine.revokedAt !== undefined
    )
      throw new Error("Machine access denied.");
    if (args.expectedExecution === null && workspace.execution) return false;
    if (
      args.expectedExecution === null &&
      (!machine.heartbeatAt ||
        Date.now() - machine.heartbeatAt >= MACHINE_OFFLINE_AFTER_MS)
    )
      throw new Error("The machine is offline.");
    if (args.expectedExecution) {
      const saved = workspace.execution;
      if (
        !saved ||
        saved.harness !== args.expectedExecution.harness ||
        saved.model !== args.expectedExecution.model ||
        saved.connectionRevision !== args.expectedExecution.connectionRevision
      )
        return false;
      if (
        args.execution.harness !== saved.harness ||
        (saved.harness !== "codex" && args.execution.model !== saved.model) ||
        args.execution.connectionRevision <= saved.connectionRevision ||
        !machine.heartbeatAt ||
        Date.now() - machine.heartbeatAt >= MACHINE_OFFLINE_AFTER_MS
      )
        throw new Error("Saved connection cannot be refreshed.");
    }
    assertExecutionAvailable(args.execution, machine.connections);
    await ctx.db.patch(workspace._id, { execution: args.execution });
    return true;
  },
});
export const status = query({
  args: {},
  handler: async (ctx) => {
    const workspace = await userWorkspace(ctx);
    const machines = await ctx.db
      .query("machines")
      .withIndex("by_workspace", (q) =>
        q.eq("workspaceId", workspace.workspaceId),
      )
      .collect();
    return {
      activeMachineId: workspace.activeMachineId ?? null,
      execution: workspace.execution ?? null,
      machines: machines.map(({ credentialHash: _hash, ...machine }) => ({
        ...machine,
        connectionStatus:
          machine.revokedAt !== undefined
            ? "revoked"
            : !machine.heartbeatAt ||
                Date.now() - machine.heartbeatAt > MACHINE_OFFLINE_AFTER_MS
              ? "offline"
              : machine.connectionStatus,
      })),
    };
  },
});

// A reconnect never creates or adopts records, and cannot revive a revoked token.
export const reconnect = query({
  args: { token: v.string(), protocolVersion: v.number() },
  handler: async (ctx, args) => {
    const { machine, workspace } = await authenticateMachine(
      ctx,
      args.token,
      args.protocolVersion,
    );
    return {
      machineId: machine._id,
      workspaceId: workspace.workspaceId,
      protocolVersion: machine.protocolVersion,
      publicKeyFingerprint: machine.publicKeyFingerprint,
      credentialRevision: machine.credentialRevision,
    };
  },
});
