// @vitest-environment node
import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import schema from "../../../convex/schema";
import { charge } from "../../../convex/operationalLimits";
import {
  OPERATIONAL_LIMITS as LIMITS,
  MINUTE,
  DAY,
  assertArtifacts,
} from "../../src/shared/operationalLimits";
import {
  bindTestMachines,
  testMachineToken,
  testExecution,
} from "./machineFixture";
const modules = import.meta.glob("../../../convex/**/*.ts");
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
async function setup() {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "alice" });
  const bob = t.withIdentity({ subject: "bob" });
  await alice.mutation("machines:provision" as any, {});
  await bob.mutation("machines:provision" as any, {});
  await bindTestMachines(t);
  await t.mutation("apps:seedApp" as any, {
    _runtimeToken: testMachineToken,
    appId: "limits",
    slug: "limits",
    name: "Limits",
    files: [],
    manifestUrl: "/artifacts/manifest.json",
    stateJson: "{}",
    buildLog: "fixture",
  });
  return { t, alice, bob };
}
it("admits authenticated new owners without provisioning and retains their budgets after setup", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-05T12:00:00Z"));
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server");
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "alice" });
  const bob = t.withIdentity({ subject: "bob" });
  const args = { serverToken: "server", metrics: false };
  await alice.mutation("operations:admit" as any, args);
  expect(await t.run((ctx) => ctx.db.query("workspaces").collect())).toEqual(
    [],
  );
  await bob.mutation("operations:admit" as any, args);
  await alice.mutation("machines:provision" as any, {});
  await alice.mutation("operations:admit" as any, args);
  const counters = await t.run((ctx) =>
    ctx.db.query("operationalUsage").collect(),
  );
  expect(counters).toHaveLength(4);
  for (const key of ["apiRequests/minute", "apiRequests/day"]) {
    expect(
      counters.find(
        (row) => row.workspaceId === "workspace:alice" && row.key === key,
      )?.value,
    ).toBe(2);
    expect(
      counters.find(
        (row) => row.workspaceId === "workspace:bob" && row.key === key,
      )?.value,
    ).toBe(1);
  }
});
it("preserves admission budgets for existing workspace IDs", async () => {
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server");
  const t = convexTest(schema, modules);
  await t.run((ctx) =>
    ctx.db.insert("workspaces", {
      ownerId: "alice",
      workspaceId: "existing-workspace",
      sandboxId: "",
      connectionRevision: 0,
    }),
  );
  await t
    .withIdentity({ subject: "alice" })
    .mutation("operations:admit" as any, {
      serverToken: "server",
      metrics: true,
    });
  const counters = await t.run((ctx) =>
    ctx.db.query("operationalUsage").collect(),
  );
  expect(counters).toHaveLength(3);
  expect(
    counters.every((row) => row.workspaceId === "existing-workspace"),
  ).toBe(true);
  expect(counters.find((row) => row.key === "metrics/minute")?.value).toBe(1);
});
it("rejects admission without both a user identity and the server token", async () => {
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server");
  const t = convexTest(schema, modules);
  await expect(
    t.mutation("operations:admit" as any, {
      serverToken: "server",
      metrics: false,
    }),
  ).rejects.toThrow("Sign in");
  await expect(
    t.withIdentity({ subject: "alice" }).mutation("operations:admit" as any, {
      serverToken: "wrong",
      metrics: false,
    }),
  ).rejects.toThrow("Server authentication required");
  expect(
    await t.run((ctx) => ctx.db.query("operationalUsage").collect()),
  ).toEqual([]);
});
it("separates UTC day and minute buckets even at midnight and never shares workspace budgets", async () => {
  const t = convexTest(schema, modules);
  const bucket = Math.floor(Date.now() / DAY) * DAY;
  await t.run(async (ctx) => {
    await charge(
      { ...ctx, workspaceId: "alice" },
      "requests",
      2,
      2,
      MINUTE,
      bucket,
    );
    await charge(
      { ...ctx, workspaceId: "alice" },
      "requests",
      2,
      20,
      DAY,
      bucket,
    );
    await charge(
      { ...ctx, workspaceId: "bob" },
      "requests",
      1,
      2,
      MINUTE,
      bucket,
    );
  });
  await expect(
    t.run((ctx) =>
      charge(
        { ...ctx, workspaceId: "alice" },
        "requests",
        1,
        2,
        MINUTE,
        bucket,
      ),
    ),
  ).rejects.toThrow();
  expect(
    await t.run((ctx) => ctx.db.query("operationalUsage").collect()),
  ).toHaveLength(3);
});
it("rejects oversized UTF-8 prompts and enforces transactional submission and queue limits", async () => {
  const { t, alice, bob } = await setup();
  const submit = (prompt = "Edit fixture") =>
    alice.mutation("apps:submitPrompt" as any, {
      appId: "limits",
      prompt,
      execution: testExecution,
    });
  await expect(submit("😀".repeat(7000))).rejects.toThrow("size limit");
  for (let i = 0; i < LIMITS.submissionsPerMinute; i++) await submit();
  await expect(submit()).rejects.toThrow();
  expect(await bob.query("operations:usage" as any, {})).toMatchObject({
    counters: [],
  });
  await t.run(async (ctx) => {
    for (const counter of await ctx.db.query("operationalUsage").collect())
      await ctx.db.delete(counter._id);
    const sample = (await ctx.db.query("jobs").first())!;
    for (let i = 20; i < LIMITS.pendingJobs; i++) {
      const { _id, _creationTime, pipelineRunId, ...job } = sample;
      await ctx.db.insert("jobs", job);
    }
  });
  await expect(submit()).rejects.toThrow("queue is full");
});
it("concurrent claims admit only two jobs and repeated claims do not charge twice", async () => {
  const { t, alice } = await setup();
  // Independent apps may run in parallel; the same app remains serialized.
  for (const appId of ["two", "three"])
    await t.mutation("apps:seedApp" as any, {
      _runtimeToken: testMachineToken,
      appId,
      slug: appId,
      name: appId,
      files: [],
      manifestUrl: "/artifacts/manifest.json",
      stateJson: "{}",
      buildLog: "fixture",
    });
  const ids = [];
  for (const appId of ["limits", "two", "three"])
    ids.push(
      await alice.mutation("apps:submitPrompt" as any, {
        appId,
        prompt: "Edit",
        execution: testExecution,
      }),
    );
  const claims = await Promise.all(
    ids.map((jobId) =>
      t.mutation("apps:markJobRunning" as any, {
        _runtimeToken: testMachineToken,
        jobId,
        claimId: crypto.randomUUID(),
      }),
    ),
  );
  expect(claims.filter(Boolean)).toHaveLength(2);
  await t.mutation("apps:markJobRunning" as any, {
    _runtimeToken: testMachineToken,
    jobId: ids[0],
    claimId: crypto.randomUUID(),
  });
  expect(
    (await alice.query("operations:usage" as any, {})).counters.find(
      (c: any) => c.key === "claims/day",
    )?.value,
  ).toBe(2);
});
it("retention deletes terminal diagnostics and chunks but preserves interrupted jobs, versions and source metadata", async () => {
  const { t, alice } = await setup();
  const id = await alice.mutation("apps:submitPrompt" as any, {
    appId: "limits",
    prompt: "Old",
    execution: testExecution,
  });
  const versionCount = await t.run((ctx) => ctx.db.query("versions").collect());
  await t.run(async (ctx) => {
    const job = (await ctx.db.get(ctx.db.normalizeId("jobs", id)!))!;
    await ctx.db.patch(id, {
      status: "completed",
      submittedAt: Date.now() - 31 * DAY,
    });
    const app = (await ctx.db.query("apps").first())!;
    const interrupted = await ctx.db.insert("jobs", {
      appId: "limits",
      workspaceId: app.workspaceId,
      machineId: app.machineId,
      prompt: "Interrupted",
      submittedAt: Date.now() - 32 * DAY,
      status: "failed",
    });
    await ctx.db.patch(app._id, { interruptedJobId: interrupted });
    await ctx.db.insert("agentActivityChunks", {
      runId: job.pipelineRunId!,
      itemId: "old",
      part: 0,
      text: "old",
      workspaceId: app.workspaceId,
      machineId: app.machineId,
    });
  });
  vi.useFakeTimers();
  await t.mutation("operations:sweep" as any, {});
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  expect(
    await t.run((ctx) => ctx.db.get(ctx.db.normalizeId("jobs", id)!)),
  ).toBeNull();
  expect(await t.run((ctx) => ctx.db.query("jobs").collect())).toHaveLength(1);
  expect(await t.run((ctx) => ctx.db.query("versions").collect())).toEqual(
    versionCount,
  );
  expect(
    await t.run((ctx) => ctx.db.query("agentActivityChunks").collect()),
  ).toHaveLength(0);
});
it("rejects oversized artifacts before uploading and accepts the exact object boundary", () => {
  expect(() =>
    assertArtifacts([{ body: new Uint8Array(LIMITS.artifactBytes + 1) }]),
  ).toThrow();
  expect(() =>
    assertArtifacts([{ body: new Uint8Array(LIMITS.artifactBytes) }]),
  ).not.toThrow();
  expect(() =>
    assertArtifacts(
      Array.from({ length: LIMITS.artifactCount + 1 }, () => ({
        body: new Uint8Array(),
      })),
    ),
  ).toThrow();
});
it("denies traffic before issuing a grant and settles once in the original UTC day", async () => {
  const { t, alice, bob } = await setup();
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server");
  const machineId = await t.run(async (ctx) => {
    const m =
      (await ctx.db
        .query("machines")
        .withIndex("by_workspace", (q) =>
          q.eq("workspaceId", "workspace:alice"),
        )
        .first()) ??
      (await ctx.db
        .query("machines")
        .filter((q) => q.eq(q.field("ownerId"), "alice"))
        .first())!;
    await ctx.db.patch(m._id, { credentialPublicKey: "test-key" });
    return m._id;
  });
  const issue = () =>
    alice.mutation("machineRouting:issue" as any, {
      serverToken: "server",
      nonceHash: "a".repeat(64),
      bodyHash: "b".repeat(64),
      path: "/healthz",
      method: "GET",
    });
  const grant = await issue();
  const bucket = Math.floor(Date.now() / DAY) * DAY;
  await expect(
    bob.mutation("machineRouting:settle" as any, {
      serverToken: "server",
      id: grant.id,
      bytes: 10,
      failed: false,
    }),
  ).rejects.toThrow("access denied");
  await expect(
    alice.mutation("machineRouting:settle" as any, {
      serverToken: "server",
      id: grant.id,
      bytes: LIMITS.responseBytes + LIMITS.requestBytes + 1,
      failed: false,
    }),
  ).rejects.toThrow("size");
  vi.useFakeTimers();
  vi.setSystemTime(bucket + DAY + 1000);
  await alice.mutation("machineRouting:settle" as any, {
    serverToken: "server",
    id: grant.id,
    bytes: 10,
    failed: true,
  });
  await alice.mutation("machineRouting:settle" as any, {
    serverToken: "server",
    id: grant.id,
    bytes: 20,
    failed: true,
  });
  const rows = await t.run((ctx) => ctx.db.query("operationalUsage").collect());
  expect(rows.find((r) => r.key === "trafficBytes/day")).toMatchObject({
    bucket,
    value: 10,
  });
  expect(rows.find((r) => r.key === "proxyFailures/day")?.value).toBe(1);
  await t.run(async (ctx) => {
    const m = (await ctx.db.get(machineId))!;
    await charge(
      { ...ctx, workspaceId: m.workspaceId },
      "trafficBytes",
      LIMITS.trafficBytesPerDay,
      LIMITS.trafficBytesPerDay,
      DAY,
    );
  });
  const before = await t.run((ctx) =>
    ctx.db.query("machineRequests").collect(),
  );
  await expect(issue()).rejects.toThrow();
  expect(
    await t.run((ctx) => ctx.db.query("machineRequests").collect()),
  ).toEqual(before);
});
it("limits aggregate progress bytes and mutation counts independently", async () => {
  const { t, alice } = await setup();
  const jobId = await alice.mutation("apps:submitPrompt" as any, {
    appId: "limits",
    prompt: "Edit",
    execution: testExecution,
  });
  const claimId = crypto.randomUUID();
  const job = await t.mutation("apps:markJobRunning" as any, {
    _runtimeToken: testMachineToken,
    jobId,
    claimId,
  });
  const record = () =>
    t.mutation("agentActivity:record" as any, {
      _runtimeToken: testMachineToken,
      _claimId: claimId,
      runId: job.pipelineRunId,
      itemId: "item",
      kind: "message",
      label: "progress",
      sequence: 0,
      status: "running",
      detailChunks: 0,
      chunks: [],
    });
  await t.run(async (ctx) => {
    const row = (await ctx.db.get(ctx.db.normalizeId("jobs", jobId)!))!;
    await charge(
      { ...ctx, workspaceId: row.workspaceId },
      "progressBytes",
      LIMITS.progressBytesPerMinute,
      LIMITS.progressBytesPerMinute,
      MINUTE,
    );
  });
  await expect(record()).rejects.toThrow();
  expect(
    await t.run((ctx) => ctx.db.query("agentActivities").collect()),
  ).toHaveLength(0);
});
