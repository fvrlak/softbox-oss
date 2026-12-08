import { internalQuery, internalMutation } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { v } from "convex/values";
import {
  assertTestAccount,
  resetTables,
} from "../worker/src/shared/accountReset";
import { hashSecret } from "./machineAuth";

const target = {
  ownerId: v.string(),
  email: v.string(),
  environment: v.string(),
};
type Target = { ownerId: string; email: string; environment: string };
function assertTarget(args: Target) {
  assertTestAccount(args.environment, args.email);
  if (
    process.env.SOFTBOX_ENVIRONMENT !== args.environment ||
    !/^user_[a-zA-Z0-9]+$/.test(args.ownerId)
  )
    throw new Error("Account reset environment or identity mismatch.");
}
function scope(
  q: any,
  ownerId: string,
  workspaceIds: string[],
  machineIds: string[],
) {
  return q.or(
    q.eq(q.field("ownerId"), ownerId),
    ...workspaceIds.map((id) => q.eq(q.field("workspaceId"), id)),
    ...machineIds.map((id) => q.eq(q.field("machineId"), id)),
  );
}
async function resetFor(ctx: QueryCtx, args: Target) {
  assertTarget(args);
  const reset = await ctx.db
    .query("accountResets")
    .withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId))
    .unique();
  if (
    reset &&
    (reset.email !== args.email || reset.environment !== args.environment)
  )
    throw new Error("Reset identity mismatch.");
  return reset;
}
function summary(reset: Doc<"accountResets">) {
  return {
    ownerId: reset.ownerId,
    email: reset.email,
    environment: reset.environment,
    deleteLogin: reset.deleteLogin,
    phase: reset.phase,
    sandboxes: reset.sandboxes,
    snapshots: reset.snapshots,
  };
}

async function exclusiveSandbox(
  ctx: QueryCtx,
  ownerId: string,
  reference: string,
) {
  const machine = await ctx.db
    .query("machines")
    .filter((q) =>
      q.and(
        q.eq(q.field("providerRef"), reference),
        q.neq(q.field("ownerId"), ownerId),
      ),
    )
    .first();
  const setup = await ctx.db
    .query("daytonaSetups")
    .filter((q) =>
      q.and(
        q.eq(q.field("sandboxId"), reference),
        q.neq(q.field("ownerId"), ownerId),
      ),
    )
    .first();
  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_sandbox", (q) => q.eq("sandboxId", reference))
    .filter((q) => q.neq(q.field("ownerId"), ownerId))
    .first();
  if (machine || setup || workspace)
    throw new Error(
      "A target sandbox is referenced by another account. Reset blocked.",
    );
}

async function inventory(ctx: QueryCtx, args: Target) {
  assertTarget(args);
  const workspaces = await ctx.db
    .query("workspaces")
    .withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId))
    .take(2);
  if (workspaces.length > 1)
    throw new Error("Multiple workspaces require manual review.");
  const workspaceIds = [
    ...new Set([
      `workspace:${args.ownerId}`,
      ...workspaces.map((w) => w.workspaceId),
    ]),
  ];
  const machines = await ctx.db
    .query("machines")
    .filter((q) => scope(q, args.ownerId, workspaceIds, []))
    .take(101);
  if (machines.length > 100)
    throw new Error("Too many machines for a test account reset.");
  const machineIds = machines.map((m) => m._id);
  for (const machineId of machineIds) {
    const other = await ctx.db
      .query("workspaces")
      .filter((q) =>
        q.and(
          q.eq(q.field("activeMachineId"), machineId),
          q.neq(q.field("ownerId"), args.ownerId),
        ),
      )
      .first();
    if (other)
      throw new Error(
        "A machine is selected by another account. Reset blocked.",
      );
  }
  const rows: Record<string, any[]> = {};
  for (const table of resetTables) {
    rows[table] = await ctx.db
      .query(table)
      .filter((q) => scope(q, args.ownerId, workspaceIds, machineIds))
      .take(1001);
    if (rows[table].length > 1000)
      throw new Error(`Too many ${table} records. Manual cleanup required.`);
    for (const row of rows[table]) {
      if (
        (row.ownerId !== undefined && row.ownerId !== args.ownerId) ||
        (row.workspaceId !== undefined &&
          !workspaceIds.includes(row.workspaceId))
      )
        throw new Error("Conflicting account ownership. Reset blocked.");
    }
  }
  const blockers: string[] = [];
  if (workspaces.some((w) => w.operation))
    blockers.push("Wait for the current workspace operation to finish.");
  if (
    [...rows.daytonaSetups, ...rows.vpsSetups].some(
      (s) => s.state === "running",
    )
  )
    blockers.push("Wait for machine provisioning to finish before resetting.");
  if (machines.some((m) => m.provider === "vps") || rows.vpsSetups.length)
    blockers.push(
      "VPS cleanup is not automated. Remove its Softbox installation and data with an operator before using a reset tool that supports VPS.",
    );
  if (
    rows.versions.some(
      (version) => !version.manifestUrl.startsWith("/artifacts/"),
    )
  )
    blockers.push(
      "Legacy/external artifacts need manual review; this command only deletes portable runner storage.",
    );

  const sandboxes = new Map<
    string,
    { reference: string; setupName?: string }
  >();
  for (const machine of machines) {
    if (machine.provider === "daytona") {
      if (!machine.providerRef)
        blockers.push("A Daytona machine is missing its provider reference.");
      else
        sandboxes.set(machine.providerRef, { reference: machine.providerRef });
    }
  }
  const snapshots: string[] = [];
  for (const setup of rows.daytonaSetups) {
    const setupName = `softbox-${setup._id}`;
    snapshots.push(setupName);
    // A failed creation may have left a sandbox before its ID was recorded.
    sandboxes.set(setup.sandboxId ?? setupName, {
      reference: setup.sandboxId ?? setupName,
      setupName,
    });
  }
  if (workspaces[0]?.sandboxId && !sandboxes.has(workspaces[0].sandboxId))
    blockers.push(
      "The workspace references an unregistered sandbox. Manual review required.",
    );
  for (const reference of sandboxes.keys())
    await exclusiveSandbox(ctx, args.ownerId, reference);
  if (sandboxes.size) {
    const key = rows.connections.find((c) => c.provider === "daytona");
    if (!key)
      blockers.push(
        "Reconnect a valid Daytona key before resetting; it is required to delete the machines.",
      );
  }
  const counts = Object.fromEntries(
    resetTables.map((table) => [table, rows[table].length]),
  );
  const ids = Object.fromEntries(
    resetTables.map((table) => [table, rows[table].map((r) => r._id).sort()]),
  );
  const resources = { sandboxes: [...sandboxes.values()], snapshots };
  const fingerprint = await hashSecret(JSON.stringify({ ids, ...resources }));
  return {
    ...args,
    workspaceIds,
    machineIds,
    ...resources,
    counts,
    blockers,
    fingerprint,
    apps: rows.apps.map(({ appId, name }) => ({ appId, name })),
    activeJobs: rows.jobs
      .filter((job) => ["pending", "running"].includes(job.status))
      .map(({ _id, status }) => ({ id: _id, status })),
    setupPackages: [
      ...new Set(
        [...rows.daytonaSetups, ...rows.vpsSetups]
          .map((s) => s.packageId)
          .filter(Boolean),
      ),
    ],
    retained: [
      "Security audit history",
      "Global runner releases",
      "Provider backups and external AI-provider accounts",
    ],
  };
}

// No public endpoints: only a deployment administrator can call these functions.
export const preview = internalQuery({
  args: target,
  handler: async (ctx, args) => {
    const reset = await resetFor(ctx, args);
    return reset ? { ...summary(reset), resume: true } : inventory(ctx, args);
  },
});
export const find = internalQuery({
  args: { email: v.string(), environment: v.string() },
  handler: async (ctx, args) => {
    assertTestAccount(args.environment, args.email);
    if (args.environment !== process.env.SOFTBOX_ENVIRONMENT)
      throw new Error("Wrong reset environment.");
    const resets = await ctx.db
      .query("accountResets")
      .withIndex("by_email", (q) => q.eq("email", args.email))
      .filter((q) => q.neq(q.field("phase"), "done"))
      .take(2);
    return resets.map(summary);
  },
});
export const begin = internalMutation({
  args: { ...target, fingerprint: v.string(), deleteLogin: v.boolean() },
  handler: async (ctx, args) => {
    const existing = await resetFor(ctx, args);
    if (existing) {
      if (existing.deleteLogin !== args.deleteLogin)
        throw new Error("Resume with the original --delete-login choice.");
      return summary(existing);
    }
    const plan = await inventory(ctx, args);
    if (plan.fingerprint !== args.fingerprint)
      throw new Error("Account resources changed. Preview again.");
    if (plan.blockers.length) throw new Error(plan.blockers.join(" "));
    const now = Date.now();
    const id = await ctx.db.insert("accountResets", {
      ownerId: args.ownerId,
      email: args.email,
      environment: args.environment as "staging" | "production",
      deleteLogin: args.deleteLogin,
      phase: "external",
      sandboxes: plan.sandboxes,
      snapshots: plan.snapshots,
      workspaceIds: plan.workspaceIds,
      machineIds: plan.machineIds,
      tableIndex: 0,
      startedAt: now,
    });
    for (const machineId of plan.machineIds)
      await ctx.db.patch(machineId, {
        revokedAt: now,
        connectionStatus: "revoked",
      });
    for (const workspaceId of plan.workspaceIds) {
      const workspace = await ctx.db
        .query("workspaces")
        .withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId))
        .unique();
      if (workspace)
        await ctx.db.patch(workspace._id, {
          operation: `account-reset:${id}`,
          operationAt: now,
          runtimeStatus: "stopped",
        });
    }
    await ctx.db.insert("securityEvents", {
      ownerId: args.ownerId,
      action: "test-account.reset.started",
      createdAt: now,
    });
    return summary((await ctx.db.get(id))!);
  },
});
export const externalContext = internalQuery({
  args: target,
  handler: async (ctx, args) => {
    const reset = await resetFor(ctx, args);
    if (!reset || reset.phase !== "external") return null;
    const sandbox = reset.sandboxes[0];
    if (sandbox) await exclusiveSandbox(ctx, args.ownerId, sandbox.reference);
    const key = await ctx.db
      .query("connections")
      .withIndex("by_owner_provider", (q) =>
        q.eq("ownerId", args.ownerId).eq("provider", "daytona"),
      )
      .unique();
    return {
      sandbox: sandbox ?? null,
      snapshot: !sandbox ? (reset.snapshots[0] ?? null) : null,
      encryptedSecret: key?.encryptedSecret ?? null,
    };
  },
});
export const verifySandbox = internalQuery({
  args: { ...target, sandboxId: v.string() },
  handler: async (ctx, args) => {
    const reset = await resetFor(ctx, args);
    if (!reset || reset.phase !== "external" || !reset.sandboxes.length)
      throw new Error("No sandbox cleanup is active.");
    await exclusiveSandbox(ctx, args.ownerId, args.sandboxId);
  },
});
export const externalComplete = internalMutation({
  args: {
    ...target,
    reference: v.string(),
    kind: v.union(v.literal("sandbox"), v.literal("snapshot")),
  },
  handler: async (ctx, args) => {
    const reset = await resetFor(ctx, args);
    if (!reset || reset.phase !== "external")
      throw new Error("Reset is not deleting external resources.");
    if (args.kind === "sandbox") {
      if (reset.sandboxes[0]?.reference !== args.reference)
        throw new Error("Sandbox reset order changed.");
      await ctx.db.patch(reset._id, { sandboxes: reset.sandboxes.slice(1) });
    } else {
      if (reset.sandboxes.length || reset.snapshots[0] !== args.reference)
        throw new Error("Snapshot reset order changed.");
      await ctx.db.patch(reset._id, { snapshots: reset.snapshots.slice(1) });
    }
  },
});
export const clearBatch = internalMutation({
  args: target,
  handler: async (ctx, args) => {
    const reset = await resetFor(ctx, args);
    if (!reset) throw new Error("Start the reset first.");
    if (reset.phase === "login" || reset.phase === "done")
      return summary(reset);
    if (reset.sandboxes.length || reset.snapshots.length)
      throw new Error("External cleanup must finish before deleting records.");
    const table = resetTables[reset.tableIndex];
    if (!table) {
      await ctx.db.patch(reset._id, { phase: "login" });
      return { ...summary(reset), phase: "login" };
    }
    const rows = await ctx.db
      .query(table)
      .filter((q) =>
        scope(q, args.ownerId, reset.workspaceIds, reset.machineIds),
      )
      .take(100);
    for (const row of rows) {
      if (
        ("ownerId" in row && row.ownerId !== args.ownerId) ||
        ("workspaceId" in row &&
          row.workspaceId !== undefined &&
          !reset.workspaceIds.includes(row.workspaceId))
      )
        throw new Error("Conflicting account ownership. Cleanup stopped.");
      if (
        (table === "daytonaSetups" || table === "vpsSetups") &&
        "packageId" in row &&
        row.packageId
      )
        await ctx.storage.delete(row.packageId);
      await ctx.db.delete(row._id);
    }
    await ctx.db.patch(reset._id, {
      phase: "records",
      tableIndex: reset.tableIndex + (rows.length < 100 ? 1 : 0),
    });
    return { phase: "records", table, deleted: rows.length };
  },
});
export const finish = internalMutation({
  args: target,
  handler: async (ctx, args) => {
    const reset = await resetFor(ctx, args);
    if (!reset || reset.phase === "done") return { phase: "done" };
    if (reset.phase !== "login")
      throw new Error("Account cleanup is incomplete.");
    await ctx.db.insert("securityEvents", {
      ownerId: args.ownerId,
      action: reset.deleteLogin
        ? "test-account.purge.completed"
        : "test-account.reset.completed",
      createdAt: Date.now(),
    });
    // A deleted user's still-valid old JWT must never recreate the old workspace.
    if (reset.deleteLogin) await ctx.db.patch(reset._id, { phase: "done" });
    else await ctx.db.delete(reset._id);
    return { phase: "done", loginDeleted: reset.deleteLogin };
  },
});
