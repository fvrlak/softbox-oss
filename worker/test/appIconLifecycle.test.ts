import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "../../convex/schema";
import type { Id } from "../../convex/_generated/dataModel";

const modules = {
  "../../convex/apps.ts": () => import("../../convex/apps"),
  "../../convex/_generated/server.js": () =>
    import("../../convex/_generated/server.js"),
};
beforeEach(() => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "");
  vi.stubEnv("WORKOS_CLIENT_ID", "");
});
afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  const t = convexTest(schema, modules);
  const appId = "app_12345678";
  const id: Id<"apps"> = await t.mutation("apps:seedApp" as any, {
    appId,
    name: "Notes",
    slug: "notes",
    files: [],
    iconAssetPath: "/artifacts/starter.svg",
    manifestUrl: "/v1.json",
    buildLog: "",
    stateJson: "{}",
  });
  const app = await t.run((ctx) => ctx.db.get(id));
  const jobId = await t.run((ctx) =>
    ctx.db.insert("jobs", {
      appId,
      prompt: "Build Notes",
      status: "running",
      submittedAt: 1,
    }),
  );
  const candidate: Id<"versions"> = await t.mutation(
    "apps:recordReadyVersion" as any,
    {
      appId,
      jobId,
      files: [],
      manifestUrl: "/v2.json",
      iconAssetPath: "/artifacts/notes.svg",
      buildLog: "",
      stateJson: "{}",
    },
  );
  return { t, appId, id, seedVersion: app!.activeVersionId, candidate };
}

it("keeps the seed icon during preview, promotes the generated icon, and restores it on rollback", async () => {
  const { t, id, appId, seedVersion, candidate } = await fixture();
  expect((await t.run((ctx) => ctx.db.get(id)))?.iconAssetPath).toBe(
    "/artifacts/starter.svg",
  );
  expect(await t.run((ctx) => ctx.db.get(candidate))).toMatchObject({
    iconAssetPath: "/artifacts/notes.svg",
    runtimeHealth: "pending",
    status: "ready",
  });
  await t.mutation("apps:activateVersion" as any, {
    appId,
    versionId: candidate,
  });
  expect((await t.run((ctx) => ctx.db.get(id)))?.iconAssetPath).toBe(
    "/artifacts/notes.svg",
  );
  await t.mutation("apps:activateVersion" as any, {
    appId,
    versionId: seedVersion,
    mode: "manual",
  });
  expect((await t.run((ctx) => ctx.db.get(id)))?.iconAssetPath).toBe(
    "/artifacts/starter.svg",
  );
});

it("does not promote the icon from a failed candidate", async () => {
  const { t, id, appId, candidate } = await fixture();
  await t.run((ctx) =>
    ctx.db.patch(candidate, { status: "failed", runtimeHealth: "failed" }),
  );
  await expect(
    t.mutation("apps:activateVersion" as any, { appId, versionId: candidate }),
  ).rejects.toThrow("failed version");
  expect((await t.run((ctx) => ctx.db.get(id)))?.iconAssetPath).toBe(
    "/artifacts/starter.svg",
  );
});

it("preserves the current icon when activating legacy versions without icon metadata", async () => {
  const { t, id, appId, candidate } = await fixture();
  await t.run((ctx) => ctx.db.patch(candidate, { iconAssetPath: undefined }));
  await t.mutation("apps:activateVersion" as any, {
    appId,
    versionId: candidate,
  });
  expect((await t.run((ctx) => ctx.db.get(id)))?.iconAssetPath).toBe(
    "/artifacts/starter.svg",
  );
});
