import { bindTestMachines, testMachineToken, testClaimId } from "./hosted/machineFixture";
import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import schema from "../../convex/schema";
const modules = {
  "../../convex/agentActivity.ts": () => import("../../convex/agentActivity"),
  "../../convex/apps.ts": () => import("../../convex/apps"),
  "../../convex/_generated/server.js": () =>
    import("../../convex/_generated/server.js"),
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
async function fixture() {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  vi.stubEnv("SOFTBOX_WORKSPACE_ID", "alice");
  const t = convexTest(schema, modules);
  const runId = await t.run(async (ctx) => {
    for (const ownerId of ["alice", "bob"])
      await ctx.db.insert("workspaces", {
        ownerId,
        workspaceId: ownerId,
        sandboxId: ownerId,
        connectionRevision: 0,
      });
    const jobId = await ctx.db.insert("jobs", {
      workspaceId: "alice",
      appId: "app",
      prompt: "request",
      status: "running",
      submittedAt: 1,
    });
    return ctx.db.insert("pipelineRuns", {
      workspaceId: "alice",
      jobId,
      appId: "app",
      prompt: "request",
      status: "running",
      submittedAt: 1,
      updatedAt: 1,
    });
  });
  await bindTestMachines(t);
  return {
    t,
    runId,
    alice: t.withIdentity({ subject: "alice" }),
    bob: t.withIdentity({ subject: "bob" }),
  };
}
const paginationOpts = { numItems: 10, cursor: null };
it("persists all activity and output, paginates history, and upserts items without duplicates", async () => {
  const { t, alice, runId } = await fixture();
  for (let sequence = 0; sequence < 35; sequence++)
    await t.mutation("agentActivity:record" as any, {
      _runtimeToken: testMachineToken, _claimId: testClaimId,
      runId,
      itemId: `item-${sequence}`,
      kind: "command",
      label: "test",
      status: "running",
      sequence,
      detailChunks: 1,
      chunks: [{ part: 0, text: `Output ${sequence}` }],
    });
  await t.mutation("agentActivity:record" as any, {
    _runtimeToken: testMachineToken, _claimId: testClaimId,
    runId,
    itemId: "item-0",
    kind: "command",
    label: "test",
    status: "completed",
    sequence: 0,
    detailChunks: 2,
    chunks: [
      { part: 0, text: "Full output\n" },
      { part: 1, text: "Last section" },
    ],
  });
  const page = await alice.query("agentActivity:list" as any, {
    runId,
    paginationOpts,
  });
  expect(page.page).toHaveLength(10);
  expect(page.page[0].itemId).toBe("item-34");
  const next = await alice.query("agentActivity:list" as any, {
    runId,
    paginationOpts: { ...paginationOpts, cursor: page.continueCursor },
  });
  expect(next.page[0].itemId).toBe("item-24");
  expect(
    (
      await alice.query("agentActivity:detail" as any, {
        runId,
        itemId: "item-0",
        part: 1,
      })
    ).text,
  ).toBe("Last section");
  expect(
    (
      await alice.query("agentActivity:runs" as any, {
        appId: "app",
        paginationOpts,
      })
    ).page[0].activityVersion,
  ).toBe(1);
  await t.run(async (ctx) => {
    expect(await ctx.db.query("agentActivities").collect()).toHaveLength(35);
  });
});

it("rejects cross-workspace reads and browser writes", async () => {
  const { t, alice, bob, runId } = await fixture();
  const update = {
    runId,
    itemId: "a",
    kind: "message",
    label: "hello",
    status: "completed",
    sequence: 0,
    detailChunks: 1,
    chunks: [{ part: 0, text: "private" }],
  };
  await expect(
    alice.mutation("agentActivity:record" as any, update),
  ).rejects.toThrow("Runtime access required");
  await t.mutation("agentActivity:record" as any, {
    ...update,
    _runtimeToken: testMachineToken, _claimId: testClaimId,
  });
  await expect(
    bob.query("agentActivity:list" as any, { runId, paginationOpts }),
  ).rejects.toThrow("Workspace access denied");
  await expect(
    bob.query("agentActivity:detail" as any, { runId, itemId: "a", part: 0 }),
  ).rejects.toThrow("Workspace access denied");
  expect(
    (
      await bob.query("agentActivity:runs" as any, {
        appId: "app",
        paginationOpts,
      })
    ).page,
  ).toHaveLength(0);
});

it("cleans stored activity when a run is deleted and ignores late events", async () => {
  vi.useFakeTimers();
  const { t, alice, runId } = await fixture();
  const update = {
    _runtimeToken: testMachineToken, _claimId: testClaimId,
    runId,
    itemId: "a",
    kind: "message",
    label: "hello",
    status: "completed",
    sequence: 0,
    detailChunks: 1,
    chunks: [{ part: 0, text: "private" }],
  };
  await t.mutation("agentActivity:record" as any, update);
  await alice.mutation("apps:deletePipelineRun" as any, { runId });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  await t.mutation("agentActivity:record" as any, update);
  await t.run(async (ctx) => {
    expect(await ctx.db.query("agentActivities").collect()).toHaveLength(0);
    expect(await ctx.db.query("agentActivityChunks").collect()).toHaveLength(0);
  });
});

it("retains the final response independently of failed pipeline stages", async () => {
  const { t, alice, runId } = await fixture();
  await t.mutation("agentActivity:record" as any, {
    _runtimeToken: testMachineToken, _claimId: testClaimId,
    runId,
    itemId: "final",
    kind: "response",
    label: "Done",
    status: "completed",
    sequence: 0,
    detailChunks: 1,
    chunks: [{ part: 0, text: "Full final answer" }],
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "failed", failureStage: "build" });
    await ctx.db.insert("pipelineStages", {
      workspaceId: "alice",
      appId: "app",
      runId,
      key: "agent",
      label: "Agent",
      sortOrder: 20,
      status: "failed",
      startedAt: 1,
      updatedAt: 2,
      detail: "Build error",
    });
  });
  const { page } = await alice.query("agentActivity:runs" as any, {
    appId: "app",
    paginationOpts,
  });
  expect(page[0].response.itemId).toBe("final");
  expect(
    (
      await alice.query("agentActivity:detail" as any, {
        runId,
        itemId: "final",
        part: 0,
      })
    ).text,
  ).toBe("Full final answer");
  expect(
    (await alice.query("agentActivity:list" as any, { runId, paginationOpts }))
      .page,
  ).toHaveLength(0);
});
