import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import schema from "../../../convex/schema";
import { hashSecret } from "../../../convex/machineAuth";
import { PAIRING_TTL_MS } from "../../src/shared/machineProtocol";
const modules = {
  "../../../convex/machines.ts": () => import("../../../convex/machines"),
  "../../../convex/apps.ts": () => import("../../../convex/apps"),
  "../../../convex/agentActivity.ts": () =>
    import("../../../convex/agentActivity"),
  "../../../convex/_generated/server.js": () =>
    import("../../../convex/_generated/server.js"),
};
const claimId = "11111111-1111-4111-8111-111111111111";
const fingerprint = "a".repeat(64);
const choice = { harness: "claude-code", model: "test-model", connectionRevision: 1 };
const health = {
  runnerVersion: "1.0.0",
  capabilities: {
    jobs: true,
    appRequests: false,
    metrics: true,
    lifecycle: [],
  },
  connections: [{ ...choice, ready: true }],
  status: "ready",
  update: { state: "current" },
};
beforeEach(() => vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
async function invitation(t: any, subject = "alice", provider = "daytona") {
  const owner = t.withIdentity({ subject });
  const workspaceId = await owner.mutation("machines:provision", {});
  const code = randomBytes(32).toString("hex");
  const token = `sbm1.${randomBytes(32).toString("hex")}`;
  await owner.mutation("machines:beginPairing", {
    codeHash: await hashSecret(code),
    publicKeyFingerprint: fingerprint,
    provider,
    ...(provider === "daytona"
      ? { providerRef: `${subject}-sandbox` }
      : { endpoint: "https://machine.example.com" }),
  });
  return {
    owner,
    workspaceId,
    token,
    redemption: {
      code,
      credentialHash: await hashSecret(token),
      publicKeyFingerprint: fingerprint,
      runnerVersion: "1.0.0",
      protocolVersion: 1,
    },
  };
}
async function paired(t: any, subject = "alice", provider = "daytona") {
  const invite = await invitation(t, subject, provider);
  const identity = {
    ...(await t.mutation("machines:redeemPairing", invite.redemption)),
    token: invite.token,
  };
  await t.mutation("machines:heartbeat", { ...identity, ...health });
  await invite.owner.mutation("machines:selectExecution", {
    machineId: identity.machineId,
    execution: choice,
  });
  const auth = { _runtimeToken: identity.token, _protocolVersion: 1, _claimId: claimId };
  return { ...invite, identity, auth };
}
async function seed(t: any, auth: any, appId: string) {
  await t.mutation("apps:seedApp", {
    ...auth,
    appId,
    slug: appId,
    name: appId,
    files: [],
    manifestUrl: "/artifacts/initial.json",
    buildLog: "",
    stateJson: "{}",
  });
}
describe("machine protocol authorization", () => {
  it("publishes a full OpenCode catalog and allows selecting a model beyond the old cutoff", async () => {
    const t = convexTest(schema, modules);
    const a = await paired(t);
    const connections = Array.from({ length: 130 }, (_, n) => ({
      harness: "opencode", model: `opencode/model-${n}`, connectionRevision: 1, ready: true,
    }));
    await t.mutation("machines:heartbeat" as any, { ...a.identity, ...health, connections });
    const { ready: _, ...execution } = connections.at(-1)!;
    await a.owner.mutation("machines:selectExecution", { machineId: a.identity.machineId, execution });
    await expect(t.mutation("machines:heartbeat" as any, {
      ...a.identity, ...health, connections: Array.from({ length: 601 }, () => connections[0]),
    })).rejects.toThrow("Invalid machine health");
  });
  it("requires owner authentication and does not adopt anonymous app data", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation("machines:provision" as any, {})).rejects.toThrow(
      "Sign in",
    );
    const a = await invitation(t);
    expect(await a.owner.mutation("machines:provision", {})).toBe(
      a.workspaceId,
    );
    await expect(
      t.mutation("machines:beginPairing" as any, {
        codeHash: a.redemption.credentialHash,
        publicKeyFingerprint: fingerprint,
        provider: "daytona",
        providerRef: "other",
      }),
    ).rejects.toThrow("Sign in");
    await expect(
      t.mutation("machines:redeemPairing" as any, {
        ...a.redemption,
        publicKeyFingerprint: "b".repeat(64),
      }),
    ).rejects.toThrow("fingerprint");
  });
  it("does not consume an invitation offered by a different owner", async () => {
    const t = convexTest(schema, modules);
    const a = await invitation(t);
    await expect(t.mutation("machines:redeemPairing" as any, {
      ...a.redemption, expectedOwnerId: "someone-else",
    })).rejects.toThrow("owner mismatch");
    const result = await t.mutation("machines:redeemPairing" as any, {
      ...a.redemption, expectedOwnerId: "alice",
    });
    expect(result.workspaceId).toBe(a.workspaceId);
  });
  it("redeems exactly once under concurrent requests and stores no bearer/code", async () => {
    const t = convexTest(schema, modules);
    const a = await invitation(t);
    const results = await Promise.allSettled([
      t.mutation("machines:redeemPairing" as any, a.redemption),
      t.mutation("machines:redeemPairing" as any, a.redemption),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(
      t.mutation("machines:redeemPairing" as any, a.redemption),
    ).rejects.toThrow("already used");
    const records = await t.run(async (ctx) => ({
      machines: await ctx.db.query("machines").collect(),
      pairings: await ctx.db.query("machinePairings").collect(),
    }));
    expect(records.machines).toHaveLength(1);
    expect(JSON.stringify(records)).not.toContain(a.token);
    expect(JSON.stringify(records)).not.toContain(a.redemption.code);
    const status = await a.owner.query("machines:status", {});
    expect(status.machines[0]).not.toHaveProperty("credentialHash");
  });
  it("rejects expired invitations, replaced invitations, and unsupported protocols", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const a = await invitation(t);
    await expect(
      t.mutation("machines:redeemPairing" as any, {
        ...a.redemption,
        protocolVersion: 99,
      }),
    ).rejects.toThrow("protocol");
    vi.advanceTimersByTime(PAIRING_TTL_MS);
    await expect(
      t.mutation("machines:redeemPairing" as any, a.redemption),
    ).rejects.toThrow("expired");
    const b = await invitation(t);
    const c = await invitation(t);
    await expect(
      t.mutation("machines:redeemPairing" as any, b.redemption),
    ).rejects.toThrow("already used");
    await expect(
      t.mutation("machines:redeemPairing" as any, c.redemption),
    ).resolves.toBeTruthy();
  });
  it.each(["daytona", "vps"])(
    "rotates, reconnects and revokes %s machine credentials",
    async (provider) => {
      const t = convexTest(schema, modules);
      const a = await paired(t, "alice", provider);
      await expect(
        t.mutation("machines:heartbeat" as any, {
          ...a.identity,
          workspaceId: "forged",
          ...health,
        }),
      ).rejects.toThrow("scope");
      await expect(
        t.mutation("machines:heartbeat" as any, {
          ...a.identity,
          protocolVersion: 2,
          ...health,
        }),
      ).rejects.toThrow("protocol");
      const next = `sbm1.${randomBytes(32).toString("hex")}`;
      await t.mutation("machines:rotateCredential" as any, {
        ...a.identity,
        nextCredentialHash: await hashSecret(next),
      });
      await expect(
        t.mutation("machines:heartbeat" as any, { ...a.identity, ...health }),
      ).rejects.toThrow("authentication");
      const identity = { ...a.identity, token: next };
      await expect(
        t.mutation("machines:rotateCredential" as any, {
          ...identity,
          nextCredentialHash: await hashSecret(a.token),
        }),
      ).rejects.toThrow("already used");
      expect(
        await t.query("machines:reconnect" as any, {
          token: next,
          protocolVersion: 1,
        }),
      ).toMatchObject({ machineId: identity.machineId, credentialRevision: 2 });
      expect(
        await t.mutation("machines:heartbeat" as any, {
          ...identity,
          ...health,
        }),
      ).toMatchObject({ credentialRevision: 2 });
      expect(
        await t.mutation("machines:heartbeat" as any, {
          ...identity,
          ...health,
        }),
      ).toMatchObject({ credentialRevision: 2 });
      await a.owner.mutation("machines:revoke", {
        machineId: identity.machineId,
      });
      await expect(
        t.mutation("machines:heartbeat" as any, { ...identity, ...health }),
      ).rejects.toThrow("authentication");
      await expect(
        t.query("apps:listApps" as any, { _runtimeToken: next }),
      ).rejects.toThrow("authentication");
    },
  );
  it("pins execution, isolates claims and candidate writes, and preserves preview-before-promotion", async () => {
    const t = convexTest(schema, modules);
    const a = await paired(t);
    const b = await paired(t, "bob");
    await seed(t, a.auth, "alice-app");
    await seed(t, b.auth, "bob-app");
    const id = await a.owner.mutation("apps:submitPrompt", {
      appId: "alice-app",
      prompt: "edit",
    });
    const job = await t.query("apps:getJob" as any, { ...a.auth, jobId: id });
    expect(job).toMatchObject({
      machineId: a.identity.machineId,
      workspaceId: a.workspaceId,
      execution: choice,
    });
    await expect(
      t.mutation("apps:markJobRunning" as any, { claimId, ...b.auth, jobId: id }),
    ).rejects.toThrow("access denied");
    await expect(
      a.owner.mutation("apps:markJobRunning", { jobId: id }),
    ).rejects.toThrow("authentication");
    await expect(
      t.mutation("apps:markJobRunning" as any, { claimId,
        ...a.auth,
        _protocolVersion: 2,
        jobId: id,
      }),
    ).rejects.toThrow("protocol");
    expect(await t.query("apps:getNextPendingJob" as any, b.auth)).toBeNull();
    await t.mutation("apps:markJobRunning" as any, { claimId, ...a.auth, jobId: id });
    const candidate = {
      ...a.auth,
      appId: "alice-app",
      jobId: id,
      manifestUrl: "/artifacts/candidate.json",
      buildLog: "",
      stateJson: "{}",
      files: [],
    };
    await expect(
      t.mutation("apps:recordReadyVersion" as any, {
        ...candidate,
        appId: "bob-app",
      }),
    ).rejects.toThrow("mismatch");
    const versionId = await t.mutation(
      "apps:recordReadyVersion" as any,
      candidate,
    );
    const version = await t.run((ctx) => ctx.db.get(versionId));
    expect(version).toMatchObject({
      status: "ready",
      runtimeHealth: "pending",
      machineId: a.identity.machineId,
    });
    await expect(
      t.mutation("apps:recordReadyVersion" as any, candidate),
    ).resolves.toBe(versionId);
    const app = await t.run((ctx) =>
      ctx.db
        .query("apps")
        .withIndex("by_appId", (q) => q.eq("appId", "alice-app"))
        .first(),
    );
    expect(app?.activeVersionId).not.toBe(versionId);
    await expect(
      b.owner.mutation("machines:revoke", { machineId: a.identity.machineId }),
    ).rejects.toThrow("access denied");
  });
  it("rejects offline/unavailable choices and changed connection revisions without fallback", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const a = await paired(t);
    await seed(t, a.auth, "app");
    const id = await a.owner.mutation("apps:submitPrompt", {
      appId: "app",
      prompt: "edit",
    });
    await t.mutation("machines:heartbeat" as any, {
      ...a.identity,
      ...health,
      connections: [{ ...choice, connectionRevision: 2, ready: true }],
    });
    await expect(
      t.mutation("apps:markJobRunning" as any, { claimId, ...a.auth, jobId: id }),
    ).rejects.toThrow("unavailable");
    await expect(
      a.owner.mutation("apps:submitPrompt", { appId: "app", prompt: "edit" }),
    ).rejects.toThrow("unavailable");
    await expect(
      t.mutation("machines:heartbeat" as any, { ...a.identity, ...health }),
    ).rejects.toThrow("backwards");
    await t.mutation("machines:heartbeat" as any, {
      ...a.identity,
      ...health,
      connections: [],
    });
    await expect(
      t.mutation("machines:heartbeat" as any, { ...a.identity, ...health }),
    ).rejects.toThrow("backwards");
    await t.mutation("machines:heartbeat" as any, {
      ...a.identity,
      ...health,
      connections: [{ ...choice, connectionRevision: 2, ready: true }],
    });
    await a.owner.mutation("machines:selectExecution", {
      machineId: a.identity.machineId,
      execution: { ...choice, connectionRevision: 2 },
    });
    vi.advanceTimersByTime(90_001);
    await expect(
      a.owner.mutation("apps:submitPrompt", { appId: "app", prompt: "edit" }),
    ).rejects.toThrow("unavailable");
    expect(
      (await a.owner.query("machines:status", {})).machines[0].connectionStatus,
    ).toBe("offline");
  });
  it("refreshes the owner's saved model after reconnecting while old jobs stay fenced", async () => {
    const t = convexTest(schema, modules);
    const a = await paired(t);
    await seed(t, a.auth, "app");
    const oldJob = await a.owner.mutation("apps:submitPrompt", { appId: "app", prompt: "old edit" });
    const current = { ...choice, connectionRevision: 2 };
    await t.mutation("machines:heartbeat" as any, {
      ...a.identity, ...health, connections: [{ ...current, ready: true }],
    });
    await expect(a.owner.mutation("machines:selectExecution", {
      machineId: a.identity.machineId, execution: current, expectedExecution: choice,
    })).resolves.toBe(true);
    expect((await a.owner.query("machines:status", {})).execution).toEqual(current);
    const newJob = await a.owner.mutation("apps:submitPrompt", { appId: "app", prompt: "new edit" });
    expect(await t.run(ctx => ctx.db.get(newJob))).toMatchObject({ execution: current });
    await expect(t.mutation("apps:markJobRunning" as any, { claimId, ...a.auth, jobId: oldJob })).rejects.toThrow("unavailable");
  });
  it("does not overwrite a newer owner selection with a delayed connection refresh", async () => {
    const t = convexTest(schema, modules);
    const a = await paired(t);
    const current = { ...choice, connectionRevision: 2 };
    const other = { ...current, model: "another-model" };
    await t.mutation("machines:heartbeat" as any, {
      ...a.identity, ...health, connections: [{ ...current, ready: true }, { ...other, ready: true }],
    });
    await a.owner.mutation("machines:selectExecution", { machineId: a.identity.machineId, execution: other });
    await expect(a.owner.mutation("machines:selectExecution", {
      machineId: a.identity.machineId, execution: current, expectedExecution: choice,
    })).resolves.toBe(false);
    expect((await a.owner.query("machines:status", {})).execution).toEqual(other);
  });
  it("activates a first Codex connection without overwriting a selection made in another tab", async () => {
    const t = convexTest(schema, modules);
    const a = await invitation(t);
    const identity = {
      ...(await t.mutation("machines:redeemPairing" as any, a.redemption)),
      token: a.token,
    };
    const codex = {
      harness: "codex",
      model: "catalog-default",
      connectionRevision: 1,
    };
    await t.mutation("machines:heartbeat" as any, {
      ...identity,
      ...health,
      connections: [
        { ...codex, ready: true },
        { ...choice, ready: true },
      ],
    });
    await expect(
      a.owner.mutation("machines:selectExecution", {
        machineId: identity.machineId,
        execution: codex,
        expectedExecution: null,
      }),
    ).resolves.toBe(true);
    await a.owner.mutation("machines:selectExecution", {
      machineId: identity.machineId,
      execution: choice,
    });
    await expect(
      a.owner.mutation("machines:selectExecution", {
        machineId: identity.machineId,
        execution: codex,
        expectedExecution: null,
      }),
    ).resolves.toBe(false);
    expect((await a.owner.query("machines:status", {})).execution).toEqual(
      choice,
    );
  });
  it("refreshes native Codex when its catalog model changes after reconnecting", async () => {
    const t = convexTest(schema, modules);
    const a = await paired(t);
    const old = {
      harness: "codex",
      model: "old-catalog-model",
      connectionRevision: 1,
    };
    await t.mutation("machines:heartbeat" as any, {
      ...a.identity,
      ...health,
      connections: [{ ...old, ready: true }],
    });
    await a.owner.mutation("machines:selectExecution", {
      machineId: a.identity.machineId,
      execution: old,
    });
    const current = {
      ...old,
      model: "new-catalog-model",
      connectionRevision: 2,
    };
    await t.mutation("machines:heartbeat" as any, {
      ...a.identity,
      ...health,
      connections: [{ ...current, ready: true }],
    });
    await expect(
      a.owner.mutation("machines:selectExecution", {
        machineId: a.identity.machineId,
        execution: current,
        expectedExecution: old,
      }),
    ).resolves.toBe(true);
    expect((await a.owner.query("machines:status", {})).execution).toEqual(
      current,
    );
  });
  it("does not refresh a saved choice to another model or an offline connection", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const a = await paired(t);
    const current = { ...choice, connectionRevision: 2 };
    const other = { ...current, model: "another-model" };
    await t.mutation("machines:heartbeat" as any, {
      ...a.identity, ...health, connections: [{ ...current, ready: true }, { ...other, ready: true }],
    });
    await expect(a.owner.mutation("machines:selectExecution", {
      machineId: a.identity.machineId, execution: other, expectedExecution: choice,
    })).rejects.toThrow("cannot be refreshed");
    vi.advanceTimersByTime(90_001);
    await expect(a.owner.mutation("machines:selectExecution", {
      machineId: a.identity.machineId, execution: current, expectedExecution: choice,
    })).rejects.toThrow("cannot be refreshed");
    expect((await a.owner.query("machines:status", {})).execution).toEqual(choice);
  });
  it("never rebinds old apps when a revoked machine is replaced", async () => {
    const t = convexTest(schema, modules);
    const a = await paired(t);
    await seed(t, a.auth, "old");
    await a.owner.mutation("apps:setSelectedApp", { shellId: "browser", appId: "old" });
    expect(await a.owner.query("apps:listApps", {})).toHaveLength(1);
    expect(await a.owner.query("apps:getShellSelection", { shellId: "browser" }))
      .toMatchObject({ selectedAppId: "old" });
    await expect(invitation(t)).rejects.toThrow("Revoke");
    await a.owner.mutation("machines:revoke", {
      machineId: a.identity.machineId,
    });
    expect(await a.owner.query("apps:listApps", {})).toEqual([]);
    expect(await a.owner.query("apps:getShellSelection", { shellId: "browser" }))
      .toMatchObject({ selectedAppId: null });
    const replacement = await paired(t);
    expect(await t.query("apps:listApps" as any, replacement.auth)).toEqual([]);
    expect(await a.owner.query("apps:listApps", {})).toEqual([]);
    expect(await a.owner.query("apps:getShellState", { appId: "old" })).toBeNull();
    await expect(seed(t, replacement.auth, "old")).rejects.toThrow(
      "access denied",
    );
    await expect(
      a.owner.mutation("apps:submitPrompt", { appId: "old", prompt: "edit" }),
    ).rejects.toMatchObject({ data: expect.stringContaining("another machine") });
    await seed(t, replacement.auth, "new");
    expect(await a.owner.query("apps:listApps", {})).toMatchObject([{ appId: "new" }]);
    expect(await a.owner.query("apps:getShellState", { appId: "new" })).not.toBeNull();
    await a.owner.mutation("apps:setSelectedApp", { shellId: "browser", appId: "new" });
    expect(await a.owner.query("apps:getShellSelection", { shellId: "browser" }))
      .toMatchObject({ selectedAppId: "new" });
    await a.owner.mutation("apps:submitPrompt", { appId: "new", prompt: "edit" });
    const apps = await t.run(ctx => ctx.db.query("apps").collect());
    expect(apps.find(app => app.appId === "old")?.machineId).toBe(a.identity.machineId);
    await expect(
      t.query("apps:listApps" as any, { _runtimeToken: "old-global-token" }),
    ).rejects.toThrow("authentication");
  });
  it("revocation blocks reports and completion of already claimed jobs", async () => {
    const t = convexTest(schema, modules);
    const a = await paired(t);
    await seed(t, a.auth, "app");
    const jobId = await a.owner.mutation("apps:submitPrompt", {
      appId: "app",
      prompt: "edit",
    });
    const job = await t.mutation("apps:markJobRunning" as any, { claimId,
      ...a.auth,
      jobId,
    });
    await a.owner.mutation("machines:revoke", {
      machineId: a.identity.machineId,
    });
    await expect(
      t.mutation("apps:recordPipelineStage" as any, {
        ...a.auth,
        appId: "app",
        runId: job.pipelineRunId,
        key: "agent",
        status: "completed",
      }),
    ).rejects.toThrow("authentication");
    await expect(
      t.mutation("apps:recordReadyVersion" as any, {
        ...a.auth,
        appId: "app",
        jobId,
        manifestUrl: "/candidate.json",
        buildLog: "",
        stateJson: "{}",
        files: [],
      }),
    ).rejects.toThrow("authentication");
    expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({
      status: "running",
    });
  });
  it("keeps authenticated development owners scoped while anonymous local development stays separate", async () => {
    vi.stubEnv("SOFTBOX_ENVIRONMENT", "");
    vi.stubEnv("WORKOS_CLIENT_ID", "");
    const t = convexTest(schema, modules);
    const a = await paired(t);
    await seed(t, a.auth, "app");
    const jobId = await a.owner.mutation("apps:submitPrompt", {
      appId: "app",
      prompt: "edit",
    });
    expect(
      await t.mutation("apps:markJobRunning" as any, { claimId, ...a.auth, jobId }),
    ).toMatchObject({
      machineId: a.identity.machineId,
      workspaceId: a.workspaceId,
      execution: choice,
    });
  });
});
