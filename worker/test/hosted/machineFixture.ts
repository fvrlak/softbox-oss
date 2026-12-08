import { hashSecret } from "../../../convex/machineAuth";
export const testClaimId = "11111111-1111-4111-8111-111111111111";
export const testMachineToken = `sbm1.${"1".repeat(64)}`;
export const testExecution = {
  harness: "claude-code" as const,
  model: "test-model",
  connectionRevision: 1,
};
// Test-only reset fixture for preexisting pipeline scenarios. Real enrollment
// is exercised through owner-authenticated pairing in machines.test.ts.
export async function bindTestMachines(t: any, token = testMachineToken) {
  await t.run(async (ctx: any) => {
    for (const workspace of await ctx.db.query("workspaces").collect()) {
      let machineId = workspace.activeMachineId;
      if (!machineId) {
        machineId = await ctx.db.insert("machines", {
          workspaceId: workspace.workspaceId,
          ownerId: workspace.ownerId,
          provider: "daytona",
          providerRef: workspace.sandboxId,
          publicKeyFingerprint: "a".repeat(64),
          runnerVersion: "1.0.0",
          protocolVersion: 1,
          capabilities: {
            jobs: true,
            appRequests: true,
            metrics: true,
            lifecycle: ["start", "stop", "restart"],
          },
          connections: [{ ...testExecution, ready: true }],
          credentialHash: await hashSecret(
            workspace.ownerId === "bob" ? `sbm1.${"2".repeat(64)}` : token,
          ),
          credentialRevision: 1,
          connectionStatus: "ready",
          heartbeatAt: Date.now(),
          update: { state: "current" },
          createdAt: Date.now(),
        });
        await ctx.db.patch(workspace._id, { activeMachineId: machineId });
      }
      for (const table of [
        "apps",
        "jobs",
        "versions",
        "pipelineRuns",
        "pipelineStages",
        "appFiles",
        "boxes",
      ]) {
        for (const doc of await ctx.db.query(table).collect()) {
          if (doc.workspaceId === workspace.workspaceId && !doc.machineId)
            await ctx.db.patch(doc._id, {
              machineId,
              ...(table === "jobs" ? { execution: testExecution, ...(doc.status === "running" ? { claimId: testClaimId, leaseExpiresAt: Date.now() + 60000 } : {}) } : {}),
            });
        }
      }
    }
  });
}
