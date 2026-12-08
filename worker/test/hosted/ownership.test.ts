import { bindTestMachines, testMachineToken } from "./machineFixture";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../../convex/schema";

const modules = {
  "../../../convex/system.ts": () => import("../../../convex/system"),
  "../../../convex/deployment.ts": () => import("../../../convex/deployment"),
  "../../../convex/apps.ts": () => import("../../../convex/apps"),
  "../../../convex/connections.ts": () => import("../../../convex/connections"),
  "../../../convex/workspaceControl.ts": () =>
    import("../../../convex/workspaceControl"),
  "../../../convex/_generated/server.js": () =>
    import("../../../convex/_generated/server.js"),
};
beforeEach(() => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  vi.stubEnv("SOFTBOX_DEVELOPER_USER_ID", "alice");
  vi.stubEnv("SOFTBOX_WORKSPACE_ID", "alice-workspace");
  vi.stubEnv("SOFTBOX_RUNTIME_TOKEN", testMachineToken);
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "private-server-token");
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
async function fixture() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    for (const ownerId of ["alice", "bob"]) {
      await ctx.db.insert("workspaces", {
        ownerId,
        workspaceId: `${ownerId}-workspace`,
        sandboxId: `${ownerId}-sandbox`,
        connectionRevision: 0,
      });
      await ctx.db.insert("apps", {
        workspaceId: `${ownerId}-workspace`,
        appId: `${ownerId}-app`,
        name: ownerId,
        currentStateJson: null,
        lastBuildError: null,
        lastRuntimeError: null,
        updatedAt: 0,
      });
    }
  });
  await bindTestMachines(t);
  return {
    t,
    alice: t.withIdentity({ subject: "alice" }),
    bob: t.withIdentity({ subject: "bob" }),
  };
}
describe("Convex workspace authorization", () => {
  it.each(["pending", "running"] as const)("blocks restart while own work is %s", async (status) => {
    const { t, alice } = await fixture();
    await alice.mutation("connections:save" as any, {
      token: "private-server-token", provider: "daytona", encryptedSecret: "encrypted-key",
    });
    await t.run(ctx => ctx.db.insert("jobs", {
      workspaceId: "alice-workspace", appId: "alice-app", prompt: "work", status, submittedAt: 1,
    }));
    await expect(alice.mutation("workspaceControl:request" as any, { action: "restart" })).rejects.toThrow("Wait for active work");
    expect((await alice.query("workspaceControl:status" as any, {})).operation).toBeNull();
  });

  it("authorizes and serializes restart for the owner's workspace", async () => {
    vi.useFakeTimers();
    const { t, alice, bob } = await fixture();
    await expect(t.mutation("workspaceControl:request" as any, { action: "restart" })).rejects.toThrow("Sign in");
    await alice.mutation("connections:save" as any, {
      token: "private-server-token", provider: "daytona", encryptedSecret: "encrypted-key",
    });
    await t.run(ctx => ctx.db.insert("jobs", {
      workspaceId: "bob-workspace", appId: "bob-app", prompt: "work", status: "running", submittedAt: 1,
    }));
    expect(await alice.mutation("workspaceControl:request" as any, { action: "restart" })).toEqual({ accepted: true });
    expect((await alice.query("workspaceControl:status" as any, {})).status).toBe("restarting");
    expect(await alice.mutation("workspaceControl:request" as any, { action: "stop" })).toEqual({ accepted: false });
    expect((await bob.query("workspaceControl:status" as any, {})).operation).toBeNull();
  });
  it("scopes system activity and excludes job prompts", async () => {
    const { t } = await fixture();
    await t.run(async ctx => {
      for (const owner of ["alice", "bob"])
        await ctx.db.insert("jobs", { workspaceId: `${owner}-workspace`, appId: `${owner}-app`, prompt: "private prompt", status: "running", submittedAt: 1 });
    });
    await expect(t.query("system:status" as any, {})).rejects.toThrow();
    await expect(t.query("system:status" as any, { _runtimeToken: "wrong" })).rejects.toThrow();
    await bindTestMachines(t);
    const result = await t.query("system:status" as any, { _runtimeToken: testMachineToken });
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0].appId).toBe("alice-app");
    expect(result.jobs[0]).not.toHaveProperty("prompt");
    expect(result.truncated).toBe(false);
  });
  it("keeps job diagnostics available only to the configured runtime workspace", async () => {
    const { t } = await fixture();
    const ids = await t.run(async (ctx) => {
      const own = await ctx.db.insert("jobs", { workspaceId: "alice-workspace", appId: "alice-app", prompt: "private prompt", status: "failed", submittedAt: 1, buildError: "build failed" });
      const other = await ctx.db.insert("jobs", { workspaceId: "bob-workspace", appId: "bob-app", prompt: "other", status: "pending", submittedAt: 1 });
      return { own, other };
    });
    await bindTestMachines(t);
    const args = { token: testMachineToken, jobId: ids.own };
    const diagnostics = await t.query("deployment:jobDiagnostics" as any, args);
    expect(diagnostics.status).toBe("failed");
    expect(diagnostics.buildError).toBe("build failed");
    expect(diagnostics).not.toHaveProperty("prompt");
    await expect(t.query("deployment:jobDiagnostics" as any, { ...args, token: "wrong" })).rejects.toThrow();
    await expect(t.query("deployment:jobDiagnostics" as any, { ...args, jobId: ids.other })).rejects.toThrow("Job unavailable");
  });
  it.each(["staging", "production"])("serializes %s deployment with wake, drains existing work, and resumes pending claims", async (environment) => {
    vi.stubEnv("SOFTBOX_ENVIRONMENT", environment);
    const { t, alice } = await fixture();
    const token = testMachineToken;
    const operation = "deploy:test";
    const jobId = await t.run((ctx) =>
      ctx.db.insert("jobs", {
        workspaceId: "alice-workspace",
        appId: "alice-app",
        prompt: "pending",
        status: "pending",
        submittedAt: 0,
      }),
    );
    await t.run((ctx) =>
      ctx.db.insert("jobs", {
        workspaceId: "alice-workspace",
        appId: "alice-app",
        prompt: "active",
        status: "running",
        submittedAt: 0,
      }),
    );
    await bindTestMachines(t);
    await t.mutation("deployment:acquire" as any, {
      token,
      operation,
      sandboxId: "alice-sandbox",
    });
    expect(
      await alice.mutation("workspaceControl:request" as any, {
        action: "start",
      }),
    ).toEqual({ accepted: false });
    expect(
      (await t.query("deployment:inspect" as any, { token, operation }))
        .running,
    ).toBe(1);
    expect(
      await t.mutation("apps:markJobRunning" as any, { claimId: "11111111-1111-4111-8111-111111111111",
        jobId,
        _runtimeToken: token,
      }),
    ).toBeNull();
    expect(
      await t.query("apps:getNextPendingJob" as any, { _runtimeToken: token }),
    ).toBeNull();
    expect(
      await t.query("apps:listStaleRunningJobs" as any, {
        _runtimeToken: token,
        staleBefore: Date.now(),
      }),
    ).toEqual([]);
    await expect(
      t.mutation("deployment:acquire" as any, {
        token,
        operation: "deploy:other",
        sandboxId: "alice-sandbox",
      }),
    ).rejects.toThrow("already active");
    await expect(
      t.mutation("deployment:release" as any, {
        token,
        operation: "deploy:other",
        healthy: true,
      }),
    ).rejects.toThrow("lock lost");
    await t.mutation("deployment:release" as any, {
      token,
      operation,
      healthy: true,
    });
    // Release does not allow two edits on the same app. Finish the drained job first.
    await t.run(async ctx => {
      for (const job of await ctx.db.query("jobs").collect())
        if (job.status === "running") await ctx.db.patch(job._id, { status: "completed" });
    });
    expect(
      await t.mutation("apps:markJobRunning" as any, { claimId: "11111111-1111-4111-8111-111111111111",
        jobId,
        _runtimeToken: token,
      }),
    ).toMatchObject({ status: "running" });
  });
  it("refuses unauthorized, cross-environment and conflicting app-creation operations", async () => {
    const { t } = await fixture();
    const args = {
      token: testMachineToken,
      operation: "deploy:test",
      sandboxId: "alice-sandbox",
    };
    await expect(
      t.mutation("deployment:acquire" as any, { ...args, token: "wrong" }),
    ).rejects.toThrow();
    await expect(
      t.mutation("deployment:acquire" as any, {
        ...args,
        sandboxId: "bob-sandbox",
      }),
    ).rejects.toThrow("identity mismatch");
    vi.stubEnv("SOFTBOX_ENVIRONMENT", "invalid");
    await expect(t.mutation("deployment:acquire" as any, args)).rejects.toThrow(
      "Hosted environment required",
    );
    vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
    await t.mutation("deployment:beginCreate" as any, {
      token: args.token,
      operation: "create:test",
    });
    await expect(t.mutation("deployment:acquire" as any, args)).rejects.toThrow(
      "already active",
    );
    await t.mutation("deployment:endCreate" as any, {
      token: args.token,
      operation: "create:test",
    });
    await t.mutation("deployment:acquire" as any, args);
    await expect(
      t.mutation("deployment:beginCreate" as any, {
        token: args.token,
        operation: "create:next",
      }),
    ).rejects.toThrow("workspace operation");
  });

  it("shares an outstanding wake operation and status reads never schedule another", async () => {
    vi.useFakeTimers();
    const { alice } = await fixture();
    await alice.mutation("connections:save" as any, {
      token: "private-server-token",
      provider: "daytona",
      encryptedSecret: "encrypted-key",
    });
    expect(
      await alice.mutation("workspaceControl:request" as any, {
        action: "start",
      }),
    ).toEqual({ accepted: true });
    const before = await alice.query("workspaceControl:status" as any, {});
    expect(
      await alice.mutation("workspaceControl:request" as any, {
        action: "start",
      }),
    ).toEqual({ accepted: false });
    expect(await alice.query("workspaceControl:status" as any, {})).toEqual(
      before,
    );
    expect(before.status).toBe("starting");
    await expect(
      alice.mutation("apps:submitPrompt" as any, {
        appId: "alice-app",
        prompt: "work",
      }),
    ).rejects.toThrow("workspace operation");
  });
  it("scopes app listings, denies anonymous access and guessed app IDs", async () => {
    const { t, alice, bob } = await fixture();
    await expect(t.query("apps:listApps" as any, {})).rejects.toThrow();
    const apps = await alice.query("apps:listApps" as any, {});
    expect(apps.map((app: any) => app.appId)).toEqual(["alice-app"]);
    await expect(
      bob.query("apps:getShellState" as any, { appId: "alice-app" }),
    ).resolves.toBeNull();
    await expect(
      bob.mutation("apps:deleteApp" as any, { appId: "alice-app" }),
    ).resolves.toMatchObject({ deleted: false });
    expect(await alice.query("apps:listApps" as any, {})).toHaveLength(1);
  });
  it("isolates direct job IDs and authenticates runtime access", async () => {
    const { t, bob } = await fixture();
    const jobId = await t.run((ctx) =>
      ctx.db.insert("jobs", {
        workspaceId: "alice-workspace",
        appId: "alice-app",
        prompt: "private",
        status: "pending",
        submittedAt: 0,
      }),
    );
    await bindTestMachines(t);
    await expect(bob.query("apps:getJob" as any, { jobId })).rejects.toThrow();
    await expect(
      t.query("apps:getNextPendingJob" as any, { _runtimeToken: "wrong" }),
    ).rejects.toThrow();
    expect(
      (
        await t.query("apps:getNextPendingJob" as any, {
          _runtimeToken: testMachineToken,
        })
      ).prompt,
    ).toBe("private");
  });
  it("rejects hosted AI credential writes and reads", async () => {
    const { alice } = await fixture();
    for (const provider of ["openai", "typesafe"]) {
      await expect(alice.mutation("connections:save" as any, { token: "private-server-token", provider, encryptedSecret: "must-not-store" })).rejects.toThrow();
      await expect(alice.query("connections:serverConnection" as any, { token: "private-server-token", provider })).rejects.toThrow();
    }
  });
  it("replaces and deletes only the signed-in user's encrypted connection", async () => {
    const { alice, bob } = await fixture();
    const args = {
      token: "private-server-token",
      provider: "daytona",
      encryptedSecret: "encrypted-alice",
    };
    await alice.mutation("connections:save" as any, args);
    await alice.mutation("connections:save" as any, {
      ...args,
      encryptedSecret: "replaced-alice",
    });
    expect((await alice.query("connections:status" as any, {})).daytona).toBe(
      true,
    );
    expect((await bob.query("connections:status" as any, {})).daytona).toBe(
      false,
    );
    await bob.mutation("connections:disconnect" as any, { provider: "daytona" });
    expect(
      (
        await alice.query("connections:serverConnection" as any, {
          token: args.token,
          provider: "daytona",
        })
      ).encryptedSecret,
    ).toBe("replaced-alice");
    await alice.mutation("connections:disconnect" as any, {
      provider: "daytona",
    });
    expect((await alice.query("connections:status" as any, {})).daytona).toBe(
      false,
    );
    await expect(
      alice.mutation("connections:save" as any, { ...args, token: "wrong" }),
    ).rejects.toThrow();
  });
  it("rejects forged OAuth selection and missing API credentials before queuing", async () => {
    const { alice, bob } = await fixture();
    await expect(
      bob.mutation("connections:selectMode" as any, {
        mode: "developer_oauth",
      }),
    ).rejects.toThrow();
    await expect(
      alice.mutation("apps:submitPrompt" as any, {
        appId: "alice-app",
        prompt: "Do work",
      }),
    ).rejects.toThrow("Select a harness");
    vi.stubEnv("SOFTBOX_ENVIRONMENT", "production");
    await expect(
      alice.mutation("connections:selectMode" as any, {
        mode: "developer_oauth",
      }),
    ).rejects.toThrow();
  });
});

it("backend versions require workspace ownership and runtime CAS activation", async () => {
  const { t, alice, bob } = await fixture();
  const ids = await t.run(async ctx => {
    const app = await ctx.db.query("apps").filter(q => q.eq(q.field("appId"), "alice-app")).first();
    const base = { workspaceId: "alice-workspace", appId: "alice-app", manifestUrl: "/artifacts/test", buildLog: "", stateJson: "{}", createdAt: 1, backendDigest: "a".repeat(64), runtimeHealth: "healthy" as const };
    const active = await ctx.db.insert("versions", { ...base, versionNumber: 1, status: "active" });
    const next = await ctx.db.insert("versions", { ...base, versionNumber: 2, status: "ready" });
    await ctx.db.patch(app!._id, { activeVersionId: active });
    return { active, next };
  });
  await bindTestMachines(t);
  await expect(bob.query("apps:getBackendVersion" as any, { appId: "alice-app", versionId: ids.next })).rejects.toThrow();
  expect((await alice.query("apps:getBackendVersion" as any, { appId: "alice-app", versionId: ids.next })).selected.id).toBe(ids.next);
  await expect(alice.mutation("apps:activateVersion" as any, { appId: "alice-app", versionId: ids.next })).rejects.toThrow("coordinated");
  await expect(t.mutation("apps:activateVersion" as any, { _runtimeToken: testMachineToken, appId: "alice-app", versionId: ids.next, expectedActiveId: ids.next })).rejects.toThrow("changed");
  await t.mutation("apps:activateVersion" as any, { _runtimeToken: testMachineToken, appId: "alice-app", versionId: ids.next, expectedActiveId: ids.active });
  await t.mutation("apps:activateVersion" as any, { _runtimeToken: testMachineToken, appId: "alice-app", versionId: ids.next, expectedActiveId: ids.active });
  expect((await alice.query("apps:getBackendVersion" as any, { appId: "alice-app", versionId: ids.next })).active.id).toBe(ids.next);
});
