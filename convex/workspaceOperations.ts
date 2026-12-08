"use node";
import { DaytonaMachineAdapter } from "../worker/src/machines/daytona";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { redactLogs } from "../worker/src/deploymentEnvironment";
import { decryptSecret } from "../worker/src/hosted/secrets";

export const run = internalAction({
  args: {
    workspaceId: v.string(),
    operation: v.string(),
    action: v.union(
      v.literal("start"),
      v.literal("stop"),
      v.literal("restart"),
    ),
  },
  handler: async (ctx, args) => {
    let status = "error";
    let failure: string | undefined;
    const secrets: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value && /key|token|secret|password/i.test(key)) secrets[key] = value;
    }
    const step = (label: string) =>
      ctx.runMutation(internal.workspaceControl.progress, {
        workspaceId: args.workspaceId,
        operation: args.operation,
        label,
      });
    try {
      await step("Read workspace connection");
      const { workspace, machine, encryptedSecret } = await ctx.runQuery(
        internal.workspaceControl.operationContext,
        { workspaceId: args.workspaceId, operation: args.operation },
      );
      await step("Unlock machine credentials");
      const apiKey = decryptSecret(
        encryptedSecret,
        process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!,
        {
          environment: process.env.SOFTBOX_ENVIRONMENT!,
          ownerId: workspace.ownerId,
          provider: "daytona",
        },
      );
      secrets.daytona = apiKey;
      await step("Locate hosted machine");
      if (machine.provider !== "daytona")
        throw new Error("Machine lifecycle provider is not supported yet.");
      const adapter = await DaytonaMachineAdapter.connect(
        apiKey,
        machine.providerRef!,
      );
      await ctx.runMutation(internal.workspaceControl.recordMachineSpecs, {
        workspaceId: args.workspaceId,
        operation: args.operation,
        machineSpecs: adapter.specs(),
      });
      status = await adapter.lifecycle(args.action, step);
    } catch (error) {
      // Publish the message, never the SDK request object, headers, or stack.
      const message =
        error instanceof Error ? error.message : "Machine operation failed.";
      failure = redactLogs(message, secrets)
        .replace(/\x1b\[[0-9;]*m/g, "")
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
        .slice(0, 2000);
    }
    await ctx.runMutation(internal.workspaceControl.complete, {
      workspaceId: args.workspaceId,
      operation: args.operation,
      status,
      ...(failure ? { error: failure } : {}),
    });
  },
});
