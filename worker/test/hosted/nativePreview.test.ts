import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import schema from "../../../convex/schema";
import { bindTestMachines, testMachineToken } from "./machineFixture";
const modules = import.meta.glob("../../../convex/**/*.ts");
afterEach(() => vi.unstubAllEnvs());
async function fixture() {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "alice" });
  await owner.mutation("machines:provision" as any, {});
  await bindTestMachines(t);
  const auth = { _runtimeToken: testMachineToken, _protocolVersion: 1 };
  await t.mutation("apps:seedApp" as any, { ...auth, appId: "app", name: "App", slug: "app", files: [], stateJson: "{}", manifestUrl: "/artifacts/initial", buildLog: "" });
  await t.run(async ctx => {
    const machine = (await ctx.db.query("machines").collect())[0];
    await ctx.db.patch(machine._id, { connections: [...machine.connections, { harness: "codex", model: "catalog-model", connectionRevision: 1, ready: true }] });
  });
  const source = { captureId: randomUUID(), digest: "a".repeat(64), threadId: randomUUID(), turnId: "turn", model: "native-model", connectionRevision: 1 };
  return { t, owner, auth, source };
}
it("admits only the owning runner and deduplicates native builds without applying Settings' model", async () => {
  const { t, owner, auth, source } = await fixture();
  const args = { appId: "app", source, summary: "Native edit" };
  await expect(owner.mutation("apps:enqueueNativePreview" as any, args)).rejects.toThrow("Machine authentication");
  const jobId = await t.mutation("apps:enqueueNativePreview" as any, { ...auth, ...args });
  expect(await t.mutation("apps:enqueueNativePreview" as any, { ...auth, ...args })).toBe(jobId);
  const job = await t.run(ctx => ctx.db.get(jobId as any));
  expect(job).toMatchObject({ status: "pending", nativeSource: { model: "native-model", digest: source.digest } });
  await expect(t.mutation("apps:enqueueNativePreview" as any, { ...auth, ...args, appId: "foreign" })).rejects.toThrow();
  await expect(t.mutation("apps:enqueueNativePreview" as any, { ...auth, ...args, source: { ...source, connectionRevision: 2 } })).rejects.toThrow("connection unavailable");
});
it("rejects the retired custom Codex submission path and malformed capture identities", async () => {
  const { t, owner, auth, source } = await fixture();
  await expect(owner.mutation("apps:submitPrompt" as any, { appId: "app", prompt: "Edit", execution: { harness: "codex", model: "catalog-model", connectionRevision: 1 } })).rejects.toThrow("native Codex terminal");
  await expect(t.mutation("apps:enqueueNativePreview" as any, { ...auth, appId: "app", source: { ...source, captureId: "../app" }, summary: "Edit" })).rejects.toThrow();
});
it("skips live editable workspaces while admitting their immutable native builds", async () => {
  const {t,owner,auth,source}=await fixture();
  const legacy=await owner.mutation("apps:submitPrompt" as any,{appId:"app",prompt:"Other harness edit",execution:{harness:"claude-code",model:"test-model",connectionRevision:1}});
  const native=await t.mutation("apps:enqueueNativePreview" as any,{...auth,appId:"app",source,summary:"Native edit"});
  expect((await t.query("apps:getNextPendingJob" as any,{...auth,editingApps:["app"]}))?._id).toBe(native);
  expect((await t.query("apps:getNextPendingJob" as any,{...auth,editingApps:[]}))?._id).toBe(legacy);
  expect(await t.query("apps:nativeCaptureRetained" as any,{...auth,appId:"app",captureId:source.captureId})).toBe(true);
});

it("builds completed native captures while preserving an interrupted edit and its active version", async () => {
  const { t, owner, auth, source } = await fixture();
  const { interruptedId, activeVersionId } = await t.run(async ctx => {
    const app = (await ctx.db.query("apps").first())!;
    const interruptedId = await ctx.db.insert("jobs", {
      appId: "app", workspaceId: app.workspaceId, machineId: app.machineId,
      prompt: "Older interrupted edit", status: "failed", submittedAt: Date.now() - 1000,
      failureStage: "interrupted", buildError: "Retained source requires review",
    });
    await ctx.db.patch(app._id, { interruptedJobId: interruptedId });
    return { interruptedId, activeVersionId: app.activeVersionId };
  });
  await expect(owner.mutation("apps:submitPrompt" as any, {
    appId: "app", prompt: "Other harness edit",
    execution: { harness: "claude-code", model: "test-model", connectionRevision: 1 },
  })).rejects.toThrow("interrupted edit");
  const jobId = await t.mutation("apps:enqueueNativePreview" as any, {
    ...auth, appId: "app", source, summary: "Native edit",
  });
  expect((await t.query("apps:getNextPendingJob" as any, { ...auth, editingApps: ["app"] }))?._id).toBe(jobId);
  const claimed = await t.mutation("apps:markJobRunning" as any, { ...auth, jobId, claimId: randomUUID() });
  expect(claimed).toMatchObject({ _id: jobId, nativeSource: source });
  await t.run(async ctx => {
    const app = (await ctx.db.query("apps").first())!;
    expect(app.interruptedJobId).toBe(interruptedId);
    expect(app.activeVersionId).toBe(activeVersionId);
    expect(await ctx.db.get(interruptedId)).toMatchObject({ status: "failed", failureStage: "interrupted" });
  });
});
it("ends a failed preview timeline while preserving a candidate for coordinated recovery", async () => {
  const {t,owner,auth,source}=await fixture();
  const jobId=await t.mutation("apps:enqueueNativePreview" as any,{...auth,appId:"app",source,summary:"Native edit"});
  const target=await t.run(async ctx=>{
    const app=(await ctx.db.query("apps").first())!;
    const versionId=await ctx.db.insert("versions",{workspaceId:app.workspaceId,machineId:app.machineId,appId:"app",versionNumber:2,status:"ready",runtimeHealth:"pending",manifestUrl:"/artifacts/v2",stateJson:"{}",buildLog:"",createdAt:Date.now()});
    const run=(await ctx.db.query("pipelineRuns").withIndex("by_jobId",q=>q.eq("jobId",jobId as any)).first())!;
    await ctx.db.patch(run._id,{versionId,status:"running"});
    return {versionId,runId:run._id,activeVersionId:app.activeVersionId};
  });
  await owner.mutation("apps:recordPipelineStageForVersion" as any,{appId:"app",versionId:target.versionId,key:"preview",status:"failed",detail:"Promotion rejected"});
  await t.run(async ctx=>{
    expect(await ctx.db.get(target.runId)).toMatchObject({status:"failed",failureStage:"preview"});
    expect(await ctx.db.get(target.versionId)).toMatchObject({status:"ready",runtimeHealth:"pending"});
    expect((await ctx.db.query("apps").first())?.activeVersionId).toBe(target.activeVersionId);
  });
  await owner.mutation("apps:recordPipelineStageForVersion" as any,{appId:"app",versionId:target.versionId,key:"preview",status:"running"});
  await t.run(async ctx=>{
    expect(await ctx.db.get(target.runId)).toMatchObject({status:"running"});
    expect((await ctx.db.get(target.runId))?.failedAt).toBeUndefined();
  });
});

it("binds OpenCode native captures to OpenCode credentials even when revisions overlap", async () => {
  const { t, auth, source } = await fixture();
  const args = { ...auth, appId: "app", source: { ...source, harness: "opencode" }, summary: "Native OpenCode edits" };
  await expect(t.mutation("apps:enqueueNativePreview" as any, args)).rejects.toThrow("connection unavailable");
  await t.run(async ctx => {
    const machine = (await ctx.db.query("machines").first())!;
    await ctx.db.patch(machine._id, { connections: [...machine.connections, { harness: "opencode", model: "opencode/catalog", connectionRevision: 1, ready: true }] });
  });
  const id = await t.mutation("apps:enqueueNativePreview" as any, args);
  expect(await t.run(ctx => ctx.db.get(id as any))).toMatchObject({
    execution: { harness: "opencode", model: "opencode/catalog", connectionRevision: 1 }, nativeSource: { harness: "opencode" },
  });
});
