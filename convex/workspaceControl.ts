import {
  query,
  mutation,
  internalQuery,
  internalMutation,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { userWorkspace } from "./ownership";
import { v } from "convex/values";
import { workspaceMachineSpecs } from "./schema";

export const status = query({
  args: { checkedAt: v.optional(v.number()) },
  handler: async (ctx) => {
    const workspace = await userWorkspace(ctx);
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    const infrastructure =
      machine?.provider === "daytona" &&
      Boolean(
        await ctx.db
          .query("connections")
          .withIndex("by_owner_provider", (q) =>
            q.eq("ownerId", workspace.ownerId).eq("provider", "daytona"),
          )
          .unique(),
      );
    const lifecycle =
      machine && machine.revokedAt === undefined
        ? [
            ...(infrastructure ? ["start", "stop", "restart"] : []),
            ...(machine.capabilities.lifecycle.includes("restart-runner")
              ? ["restart-runner"]
              : []),
          ]
        : [];
    const common = {
      provider: machine?.provider,
      lifecycle,
      machineSpecs: machine?.resources ?? workspace.machineSpecs ?? null,
    };
    if (machine && !workspace.operation) {
      const online =
        machine.revokedAt === undefined &&
        Boolean(
          machine.heartbeatAt && Date.now() - machine.heartbeatAt < 90000,
        ) &&
        ["ready", "busy"].includes(machine.connectionStatus);
      const stopped =
        machine.provider === "daytona" && workspace.runtimeStatus === "stopped";
      return {
        ...common,
        status: stopped
          ? "stopped"
          : online && machine.capabilities.appRequests
            ? "ready"
            : workspace.runtimeStatus === "error"
              ? "error"
              : "offline",
        operation: null,
        powerLog: stopped
          ? []
          : online
            ? [
                {
                  label: "Connected to machine",
                  state: "ok",
                  at: machine.heartbeatAt ?? 0,
                },
              ]
            : workspace.runtimeStatus === "error"
              ? (workspace.powerLog ?? [])
              : [],
      };
    }
    return {
      ...common,
      status: workspace.runtimeStatus ?? "unknown",
      operation: workspace.operation ?? null,
      powerLog: workspace.powerLog ?? [],
    };
  },
});
export const request = mutation({
  args: {
    action: v.union(
      v.literal("start"),
      v.literal("stop"),
      v.literal("restart"),
    ),
  },
  handler: async (ctx, { action }) => {
    const workspace = await userWorkspace(ctx);
    if (workspace.operation) return { accepted: false };
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    if (
      !machine ||
      machine.revokedAt !== undefined ||
      machine.provider !== "daytona"
    )
      throw new Error("Pair a Daytona machine for power controls.");
    const key = await ctx.db
      .query("connections")
      .withIndex("by_owner_provider", (q) =>
        q.eq("ownerId", workspace.ownerId).eq("provider", "daytona"),
      )
      .unique();
    if (!key) throw new Error("Connect Daytona first.");
    if (action === "stop" || action === "restart") {
      const jobs = await ctx.db.query("jobs").collect();
      if (
        jobs.some(
          (job) =>
            job.workspaceId === workspace.workspaceId &&
            ["pending", "running"].includes(job.status),
        )
      )
        throw new Error(
          "Wait for active work to finish before stopping or restarting.",
        );
    }
    const operation = `${action}:${Date.now()}`;
    await ctx.db.patch(workspace._id, {
      operation,
      operationAt: Date.now(),
      powerLog: [{ label: "Request accepted", state: "ok", at: Date.now() }],
      machineSpecs: undefined,
      runtimeStatus:
        action === "restart"
          ? "restarting"
          : action === "start"
            ? "starting"
            : "stopping",
    });
    await ctx.db.insert("securityEvents", {
      ownerId: workspace.ownerId,
      workspaceId: workspace.workspaceId,
      action: `workspace.${action}`,
      createdAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.workspaceOperations.run, {
      workspaceId: workspace.workspaceId,
      operation,
      action,
    });
    return { accepted: true };
  },
});
export const operationContext = internalQuery({
  args: { workspaceId: v.string(), operation: v.string() },
  handler: async (ctx, args) => {
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", args.workspaceId))
      .unique();
    if (!workspace || workspace.operation !== args.operation)
      throw new Error("Operation expired.");
    const connection = await ctx.db
      .query("connections")
      .withIndex("by_owner_provider", (q) =>
        q.eq("ownerId", workspace.ownerId).eq("provider", "daytona"),
      )
      .unique();
    if (!connection) throw new Error("Connection removed.");
    const machine = workspace.activeMachineId
      ? await ctx.db.get(workspace.activeMachineId)
      : null;
    if (
      !machine ||
      machine.revokedAt !== undefined ||
      machine.workspaceId !== workspace.workspaceId ||
      machine.ownerId !== workspace.ownerId
    )
      throw new Error("Machine unavailable.");
    return { workspace, machine, encryptedSecret: connection.encryptedSecret };
  },
});
export const progress = internalMutation({
  args: { workspaceId: v.string(), operation: v.string(), label: v.string() },
  handler: async (ctx, args) => {
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", args.workspaceId))
      .unique();
    if (workspace?.operation !== args.operation)
      throw new Error("Operation expired.");
    const log = (workspace.powerLog ?? []).map((entry) => ({
      ...entry,
      state: entry.state === "running" ? ("ok" as const) : entry.state,
    }));
    await ctx.db.patch(workspace._id, {
      powerLog: [
        ...log,
        {
          label: args.label,
          state: "running" as const,
          at: Date.now(),
        },
      ].slice(-20),
    });
  },
});

export const recordMachineSpecs = internalMutation({
  args: {
    workspaceId: v.string(),
    operation: v.string(),
    machineSpecs: workspaceMachineSpecs,
  },
  handler: async (ctx, args) => {
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", args.workspaceId))
      .unique();
    if (!workspace || workspace.operation !== args.operation)
      throw new Error("Operation expired.");
    await ctx.db.patch(workspace._id, { machineSpecs: args.machineSpecs });
  },
});

export const complete = internalMutation({
  args: {
    workspaceId: v.string(),
    operation: v.string(),
    status: v.string(),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", args.workspaceId))
      .unique();
    if (workspace?.operation === args.operation)
      await ctx.db.patch(workspace._id, {
        operation: undefined,
        runtimeStatus: args.status,
        powerLog: (workspace.powerLog ?? []).map((entry, index, log) =>
          index === log.length - 1
            ? {
                ...entry,
                state:
                  args.status === "error"
                    ? ("error" as const)
                    : ("ok" as const),
                ...(args.error ? { detail: args.error } : {}),
              }
            : entry,
        ),
      });
  },
});
