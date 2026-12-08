import { assertJobLease } from "./jobLease";
import {
  actionGeneric,
  internalActionGeneric,
  internalMutationGeneric,
  mutationGeneric,
  queryGeneric,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { hosted, userWorkspace } from "./ownership";
import { workspaceDb } from "./workspaceDb";
import { authenticateMachine } from "./machineAuth";
import {
  assertExecutionAvailable,
  MACHINE_OFFLINE_AFTER_MS,
} from "../worker/src/shared/machineProtocol";

function scoped(builder: any, runnerOnly = false): any {
  return (definition: any) =>
    builder({
      ...definition,
      args: {
        ...definition.args,
        _runtimeToken: v.optional(v.string()),
        _protocolVersion: v.optional(v.number()),
        _claimId: v.optional(v.string()),
        _claimJobId: v.optional(v.id("jobs")),
      },
      handler: async (ctx: any, args: any) => {
        const { _runtimeToken, _protocolVersion, _claimId, _claimJobId, ...input } = args;
        if (!hosted() && !_runtimeToken && !(await ctx.auth.getUserIdentity()))
          return definition.handler({ ...ctx, claimId: _claimId }, input);
        const authenticated = _runtimeToken
          ? await authenticateMachine(ctx, _runtimeToken, _protocolVersion)
          : null;
        if (runnerOnly && !authenticated)
          throw new Error("Machine authentication required.");
        const workspace =
          authenticated?.workspace ?? (await userWorkspace(ctx));
        const machine =
          authenticated?.machine ??
          (workspace.activeMachineId
            ? await ctx.db.get(workspace.activeMachineId)
            : null);
        if (_claimJobId) {
          const job = await ctx.db.get(_claimJobId);
          if (!authenticated || !job || job.machineId !== machine?._id || job.workspaceId !== workspace.workspaceId || (input.appId && input.appId !== job.appId)) throw new Error("Job scope mismatch");
          await assertJobLease({ machine, claimId: _claimId }, job, true);
        }
        const requireAiConnection = async () => {
          if (
            workspace.operation &&
            !(_runtimeToken && workspace.operation.startsWith("create:"))
          )
            throw new ConvexError("Wait for the workspace operation to finish.");
        };
        const pinExecution = async (app: any, choice?: any) => {
          await requireAiConnection();
          if (
            !machine ||
            machine.revokedAt !== undefined ||
            machine._id !== workspace.activeMachineId ||
            machine.workspaceId !== workspace.workspaceId ||
            machine.ownerId !== workspace.ownerId ||
            !machine.capabilities.jobs ||
            !["ready", "busy"].includes(machine.connectionStatus) ||
            !machine.heartbeatAt ||
            Date.now() - machine.heartbeatAt > MACHINE_OFFLINE_AFTER_MS
          )
            throw new ConvexError(
              "Selected machine is unavailable. Check Settings → Machines.",
            );
          if (app.machineId !== machine._id)
            throw new ConvexError(
              "This app belongs to another machine. Return to the desktop and create an app on your connected machine.",
            );
          const execution = choice ?? workspace.execution;
          if (!execution)
            throw new ConvexError(
              "Select a harness and model before submitting work.",
            );
          try {
            assertExecutionAvailable(execution, machine.connections);
          } catch {
            throw new ConvexError(
              "Your selected harness or model is unavailable. Open Settings → Harnesses and save an available selection.",
            );
          }
          return { execution, machineId: machine._id };
        };
        return definition.handler(
          {
            ...ctx,
            operationalDb: ctx.db,
            workspaceId: workspace.workspaceId,
            requireAiConnection,
            pinExecution,
            machine,
            runtimeAuthorized: Boolean(authenticated),
            claimId: _claimId,
            maintenance: workspace.operation?.startsWith("deploy:") ?? false,
            db: workspaceDb(
              ctx.db,
              workspace.workspaceId,
              authenticated?.machine._id,
              workspace.activeMachineId,
            ),
          },
          input,
        );
      },
    });
}
export const query: typeof queryGeneric = scoped(queryGeneric);
export const mutation: typeof mutationGeneric = scoped(mutationGeneric);
export const runnerQuery: typeof queryGeneric = scoped(queryGeneric, true);
export const runnerMutation: typeof mutationGeneric = scoped(
  mutationGeneric,
  true,
);
export const internalMutation = internalMutationGeneric;
export const internalAction = internalActionGeneric;
export const action = actionGeneric;
