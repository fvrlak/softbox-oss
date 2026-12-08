import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import schema from "../../../convex/schema";
import { hashSecret } from "../../../convex/machineAuth";
import { machineRoute } from "../../src/shared/machineRoute";
import {
  publicIpv4,
  responseProof,
  verifyResponse,
} from "../../src/machines/transport";

const modules = import.meta.glob("../../../convex/**/*.ts");
afterEach(() => {
  vi.unstubAllEnvs();
});
async function fixture() {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server");
  const t = convexTest(schema, modules);
  const token = `sbm1.${randomBytes(32).toString("hex")}`,
    claimId = randomUUID();
  const execution = {
    harness: "claude-code" as const,
    model: "test",
    connectionRevision: 1,
  };
  const machineId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("machines", {
      workspaceId: "workspace",
      ownerId: "alice",
      provider: "vps",
      endpoint: "https://machine.example.com",
      credentialPublicKey: "{}",
      publicKeyFingerprint: "a".repeat(64),
      credentialHash: await hashSecret(token),
      credentialRevision: 1,
      runnerVersion: "test",
      protocolVersion: 1,
      capabilities: {
        jobs: true,
        appRequests: true,
        metrics: false,
        lifecycle: [],
      },
      connections: [{ ...execution, ready: true }],
      connectionStatus: "ready",
      heartbeatAt: Date.now(),
      update: { state: "current" },
      createdAt: Date.now(),
    });
    await ctx.db.insert("workspaces", {
      workspaceId: "workspace",
      ownerId: "alice",
      sandboxId: "",
      connectionRevision: 0,
      activeMachineId: id,
      execution,
    });
    return id;
  });
  const auth = { _runtimeToken: token, _protocolVersion: 1, _claimId: claimId };
  const owner = t.withIdentity({ subject: "alice" });
  await t.mutation("apps:seedApp" as any, {
    ...auth,
    appId: "app_test",
    slug: "test",
    name: "Test",
    manifestUrl: "/artifacts/apps/app_test/v1/manifest.json",
    stateJson: "{}",
    files: [],
    buildLog: "",
  });
  const submit = () =>
    owner.mutation("apps:submitPrompt" as any, {
      appId: "app_test",
      prompt: "Edit",
    });
  return { t, auth, owner, submit, token, claimId, machineId };
}

it("rejects arbitrary proxy paths and private/transition addresses", () => {
  for (const path of [
    "//evil.com",
    "/artifacts/apps/app_test/shared/../../x",
    "/artifacts/apps/app_test/shared/a%2f.js",
    "/healthz?url=https://evil.com",
    "/api/session",
  ])
    expect(() => machineRoute(path, "GET")).toThrow();
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "::1",
    "::ffff:8.8.8.8",
    "203.0.113.5",
  ])
    expect(publicIpv4(ip)).toBe(false);
  expect(publicIpv4("8.8.8.8")).toBe(true);
});
it("authenticates response bytes, status and content type", () => {
  const response = {
    status: 200,
    contentType: "application/json",
    body: Buffer.from("{}"),
    proof: responseProof("secret", 200, "application/json", Buffer.from("{}")),
  };
  expect(() => verifyResponse("secret", response)).not.toThrow();
  for (const patch of [
    { status: 201 },
    { body: Buffer.from("other") },
    { contentType: "text/html" },
    { proof: "" },
  ])
    expect(() => verifyResponse("secret", { ...response, ...patch })).toThrow();
});
it("makes concurrent claims exclusive, fences writes and completes idempotently", async () => {
  const { t, auth, submit, claimId, owner } = await fixture();
  const jobId = await submit();
  const claims = await Promise.all([
    t.mutation("apps:markJobRunning" as any, { ...auth, jobId, claimId }),
    t.mutation("apps:markJobRunning" as any, {
      ...auth,
      jobId,
      claimId: randomUUID(),
    }),
  ]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  const candidate = {
    ...auth,
    jobId,
    appId: "app_test",
    manifestUrl: "/artifacts/apps/app_test/v2/manifest.json",
    buildLog: "ok",
    stateJson: "{}",
    files: [],
  };
  await expect(
    t.mutation("apps:recordReadyVersion" as any, {
      ...candidate,
      _claimId: randomUUID(),
    }),
  ).rejects.toThrow("lease");
  const id = await t.mutation("apps:recordReadyVersion" as any, candidate);
  expect(await t.mutation("apps:recordReadyVersion" as any, candidate)).toBe(
    id,
  );
  const state = await t.query("apps:getShellState" as any, {
    ...auth,
    appId: "app_test",
  });
  expect(state.activeVersion.versionNumber).toBe(1);
});
it("interrupts expired work without replay or activation, and rejects old progress", async () => {
  const { t, auth, submit, claimId, owner } = await fixture();
  const jobId = await submit();
  const job = await t.mutation("apps:markJobRunning" as any, {
    ...auth,
    jobId,
    claimId,
  });
  const queuedId = await submit();
  await t.run(async (ctx) => {
    await ctx.db.patch(jobId, { leaseExpiresAt: Date.now() - 1 });
  });
  await expect(
    t.mutation("apps:renewJobLease" as any, { ...auth, jobId }),
  ).rejects.toThrow("lease");
  expect(await t.mutation("apps:reconcileInterruptedJobs" as any, auth)).toBe(
    1,
  );
  await expect(
    t.mutation("apps:recordPipelineStage" as any, {
      ...auth,
      runId: job.pipelineRunId,
      appId: "app_test",
      key: "build",
      status: "completed",
    }),
  ).rejects.toThrow("lease");
  expect(
    (await t.query("apps:getJob" as any, { ...auth, jobId })).failureStage,
  ).toBe("interrupted");
  expect(
    (await t.query("apps:getShellState" as any, { ...auth, appId: "app_test" }))
      .activeVersion.versionNumber,
  ).toBe(1);
  expect(
    (await t.query("apps:getJob" as any, { ...auth, jobId: queuedId })).status,
  ).toBe("failed");
  await expect(submit()).rejects.toThrow("interrupted edit");
  const interrupted = await owner.query("apps:getShellState" as any, {
    appId: "app_test",
  });
  const interruptedRun = interrupted.latestPipelineRuns.find(
    (run: any) => run._id === job.pipelineRunId,
  );
  expect(
    interruptedRun.stages.some(
      (stage: any) =>
        stage.status === "failed" && stage.detail.includes("interrupted"),
    ),
  ).toBe(true);
  await owner.mutation("apps:requestPipelineRepair" as any, {
    appId: "app_test",
    runId: job.pipelineRunId,
  });
  const next = await t.query("apps:getNextPendingJob" as any, auth);
  expect(next._id).not.toBe(jobId);
  const recovery = await t.mutation("apps:markJobRunning" as any, {
    ...auth,
    jobId: next._id,
    claimId: randomUUID(),
  });
  expect(recovery.candidateVersionNumber).toBe(3);
});
it("binds request grants to owner, machine, path and bytes and consumes once", async () => {
  const { t, owner, token } = await fixture();
  const nonce = randomBytes(32).toString("hex");
  const request = {
    path: "/healthz",
    method: "GET",
    bodyHash: await hashSecret(""),
  };
  await expect(
    t.mutation("machineRouting:issue" as any, {
      ...request,
      serverToken: "server",
      nonceHash: await hashSecret(nonce),
    }),
  ).rejects.toThrow("Sign in");
  const grant = await owner.mutation("machineRouting:issue" as any, {
    ...request,
    serverToken: "server",
    nonceHash: await hashSecret(nonce),
  });
  const input = { token, id: grant.id, nonce, ...request };
  await expect(
    t.mutation("machineRouting:consume" as any, {
      ...input,
      path: "/__softbox/system",
    }),
  ).rejects.toThrow("denied");
  await t.mutation("machineRouting:consume" as any, input);
  await expect(
    t.mutation("machineRouting:consume" as any, input),
  ).rejects.toThrow("denied");
  await expect(
    owner.mutation("machineRouting:issue" as any, {
      ...request,
      path: "/artifacts/apps/app_foreign/shared/entry.js",
      serverToken: "server",
      nonceHash: await hashSecret(nonce),
    }),
  ).rejects.toThrow("denied");
});

it("authorizes terminal tickets only for apps on the owner's active machine", async () => {
  const { t, owner } = await fixture();
  const request = { serverToken: "server", nonceHash: "a".repeat(64),
    bodyHash: "b".repeat(64), method: "POST", path: "/__softbox/apps/app_test/codex-terminal" };
  expect(machineRoute(request.path, "POST")).toMatchObject({ kind: "codex-terminal", appId: "app_test" });
  expect(() => machineRoute(request.path, "GET")).toThrow();
  await expect(owner.mutation("machineRouting:issue" as any, request)).resolves.toHaveProperty("id");
  await expect(t.withIdentity({ subject: "bob" }).mutation("machineRouting:issue" as any, request)).rejects.toThrow();
  await expect(owner.mutation("machineRouting:issue" as any, {
    ...request, path: "/__softbox/apps/foreign/codex-terminal",
  })).rejects.toThrow("denied");
});

it("keeps the active app when preview fails and does not revive the rejected candidate", async () => {
  const { t, auth, owner, submit, claimId } = await fixture();
  const jobId = await submit();
  await t.mutation("apps:markJobRunning" as any, { ...auth, jobId, claimId });
  const versionId = await t.mutation("apps:recordReadyVersion" as any, {
    ...auth,
    jobId,
    appId: "app_test",
    manifestUrl: "/artifacts/apps/app_test/v2/manifest.json",
    buildLog: "",
    stateJson: "{}",
    files: [],
  });
  await owner.mutation("apps:reportRuntimeError" as any, {
    appId: "app_test",
    versionId,
    message: "Preview health failed",
  });
  await expect(
    owner.mutation("apps:activateVersion" as any, {
      appId: "app_test",
      versionId,
    }),
  ).rejects.toThrow("failed version");
  expect(
    (await t.query("apps:getShellState" as any, { ...auth, appId: "app_test" }))
      .activeVersion.versionNumber,
  ).toBe(1);
});

it("explicitly retries only the latest failed preview without generating or promoting", async () => {
  const { t, auth, owner, submit, claimId } = await fixture();
  const before = await owner.query("apps:getShellState" as any, {
    appId: "app_test",
  });
  const jobId = await submit();
  await t.mutation("apps:markJobRunning" as any, { ...auth, jobId, claimId });
  const versionId = await t.mutation("apps:recordReadyVersion" as any, {
    ...auth,
    jobId,
    appId: "app_test",
    manifestUrl: "/artifacts/apps/app_test/v2/manifest.json",
    buildLog: "",
    stateJson: "{}",
    files: [],
  });
  const args = {
    appId: "app_test",
    versionId,
    expectedActiveVersionId: before.activeVersion._id,
  };
  await expect(
    owner.mutation("apps:retryVersionPreview" as any, args),
  ).rejects.toThrow("failed preview");
  await owner.mutation("apps:reportRuntimeError" as any, {
    appId: "app_test",
    versionId,
    message: "Database unavailable",
  });
  await expect(
    t
      .withIdentity({ subject: "bob" })
      .mutation("apps:retryVersionPreview" as any, args),
  ).rejects.toThrow();
  await expect(
    owner.mutation("apps:retryVersionPreview" as any, {
      ...args,
      expectedActiveVersionId: versionId,
    }),
  ).rejects.toThrow("Active version changed");
  await owner.mutation("apps:retryVersionPreview" as any, args);
  const after = await owner.query("apps:getShellState" as any, {
    appId: "app_test",
  });
  expect(after.activeVersion._id).toBe(before.activeVersion._id);
  expect(after.nextReadyVersion._id).toBe(versionId);
  expect(after.latestPipelineRun.status).toBe("running");
  expect(
    after.latestPipelineRun.stages.find((s: any) => s.key === "preview"),
  ).toMatchObject({ status: "running" });
  expect(await t.run((ctx) => ctx.db.query("jobs").collect())).toHaveLength(1);
  await expect(
    owner.mutation("apps:retryVersionPreview" as any, args),
  ).rejects.toThrow("failed preview");
});

it("records live outages without rewriting a completed release as a failed preview", async () => {
  const { t, auth, owner, submit, claimId } = await fixture();
  const initial = await owner.query("apps:getShellState" as any, {
    appId: "app_test",
  });
  const jobId = await submit();
  await t.mutation("apps:markJobRunning" as any, { ...auth, jobId, claimId });
  const versionId = await t.mutation("apps:recordReadyVersion" as any, {
    ...auth,
    jobId,
    appId: "app_test",
    manifestUrl: "/artifacts/apps/app_test/v2/manifest.json",
    buildLog: "",
    stateJson: "{}",
    files: [],
  });
  await owner.mutation("apps:activateVersion" as any, {
    appId: "app_test",
    versionId,
  });
  const before = await owner.query("apps:getShellState" as any, {
    appId: "app_test",
  });
  await owner.mutation("apps:reportRuntimeError" as any, {
    appId: "app_test",
    versionId,
    message: "Machine temporarily offline",
  });
  await owner.mutation("apps:recordPipelineStageForVersion" as any, {
    appId: "app_test", versionId, key: "preview", status: "failed",
    detail: "Lost promotion reply",
  });
  const after = await owner.query("apps:getShellState" as any, {
    appId: "app_test",
  });
  expect(after.lastRuntimeError).toBe("Machine temporarily offline");
  expect(after.activeVersion._id).toBe(versionId);
  expect(after.latestPipelineRun).toEqual(before.latestPipelineRun);
  await owner.mutation("apps:activateVersion" as any, {
    appId: "app_test",
    versionId: initial.activeVersion._id,
    mode: "manual",
  });
  await owner.mutation("apps:reportRuntimeError" as any, {
    appId: "app_test",
    versionId,
    message: "Late error from the previous mount",
  });
  const demoted = await owner.query("apps:getShellState" as any, {
    appId: "app_test",
  });
  expect(demoted.latestPipelineRun).toEqual(before.latestPipelineRun);
  expect(await t.run((ctx) => ctx.db.get(versionId))).toMatchObject({
    status: "ready",
  });
});

it("VPS lifecycle exposes only runner restart and replacement preserves app bindings", async () => {
  const { t, owner, machineId } = await fixture();
  await t.run(async (ctx) => {
    await ctx.db.patch(machineId, {
      capabilities: {
        jobs: true,
        appRequests: true,
        metrics: false,
        lifecycle: ["restart-runner"],
      },
    });
  });
  const status = await owner.query("workspaceControl:status" as any, {});
  expect(status).toMatchObject({
    provider: "vps",
    lifecycle: ["restart-runner"],
    status: "ready",
  });
  await expect(
    owner.mutation("workspaceControl:request" as any, { action: "start" }),
  ).rejects.toThrow("Daytona");
  await owner.mutation("machines:revoke" as any, { machineId });
  const code = "d".repeat(64);
  await owner.mutation("machines:beginPairing" as any, {
    codeHash: await hashSecret(code),
    publicKeyFingerprint: "b".repeat(64),
    provider: "vps",
    endpoint: "https://replacement.example.com",
  });
  await t.mutation("machines:redeemPairing" as any, {
    code,
    credentialHash: await hashSecret("replacement-token"),
    publicKeyFingerprint: "b".repeat(64),
    runnerVersion: "test",
    protocolVersion: 1,
  });
  const app = await t.run(async (ctx) => ctx.db.query("apps").first());
  expect(app?.machineId).toBe(machineId);
  await expect(
    owner.mutation("machineRouting:issue" as any, {
      serverToken: "server",
      nonceHash: "c".repeat(64),
      bodyHash: "a".repeat(64),
      path: "/artifacts/apps/app_test/v1/manifest.json",
      method: "GET",
    }),
  ).rejects.toThrow();
});

it("keeps failed startup diagnostics when the paired machine is offline", async () => {
  const { t, owner, machineId } = await fixture();
  await t.run(async (ctx) => {
    const workspace = await ctx.db.query("workspaces").first();
    await ctx.db.patch(machineId, { heartbeatAt: 1 });
    await ctx.db.patch(workspace!._id, {
      runtimeStatus: "error",
      powerLog: [
        {
          label: "Checking runtime",
          state: "error",
          at: Date.now(),
          detail: "Runtime unavailable",
        },
      ],
    });
  });
  const status = await owner.query("workspaceControl:status" as any, {});
  expect(status.status).toBe("error");
  expect(status.powerLog[0].detail).toBe("Runtime unavailable");
});

it("reports a completed Daytona shutdown immediately despite a recent heartbeat", async () => {
  const { t, owner, machineId } = await fixture();
  await t.run(async (ctx) => {
    const workspace = await ctx.db.query("workspaces").first();
    await ctx.db.patch(machineId, { provider: "daytona", providerRef: "sandbox" });
    await ctx.db.patch(workspace!._id, { runtimeStatus: "stopped" });
  });
  const status = await owner.query("workspaceControl:status" as any, {});
  expect(status.status).toBe("stopped");
  expect(status.powerLog).toEqual([]);
});

it("does not report a missing heartbeat as a failed startup", async () => {
  const { t, owner, machineId } = await fixture();
  await t.run(async (ctx) => {
    await ctx.db.patch(machineId, { heartbeatAt: 1 });
  });
  const status = await owner.query("workspaceControl:status" as any, {});
  expect(status.status).toBe("offline");
  expect(status.powerLog).toEqual([]);
});
