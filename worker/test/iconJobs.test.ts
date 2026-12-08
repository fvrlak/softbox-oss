import { afterEach, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "../../convex/schema";
import type { Id } from "../../convex/_generated/dataModel";
const modules = {
  "../../convex/apps.ts": () => import("../../convex/apps"),
  "../../convex/_generated/server.js": () =>
    import("../../convex/_generated/server.js"),
};
afterEach(() => vi.unstubAllEnvs());
test("rejects obsolete Codex icon jobs while allowing ordinary app chat", async () => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "");
  vi.stubEnv("WORKOS_CLIENT_ID", "");
  const t = convexTest(schema, modules);
  await t.run((ctx) =>
    ctx.db.insert("apps", {
      appId: "app_iconjobs",
      name: "New app",
      updatedAt: 1,
      currentStateJson: null,
      lastBuildError: null,
      lastRuntimeError: null,
    }),
  );
  await expect(
    t.mutation("apps:submitPrompt" as any, {
      appId: "app_iconjobs",
      prompt: "A coin icon",
      iconOnly: true,
    }),
  ).rejects.toThrow("image service");
  const chatId = await t.mutation("apps:submitPrompt" as any, {
    appId: "app_iconjobs",
    prompt: "Now build my budget app",
  });
  const get = (id: Id<"jobs">) => t.run((ctx) => ctx.db.get(id));
  expect((await get(chatId))!.iconOnly).toBeUndefined();
  expect(await t.run((ctx) => ctx.db.query("jobs").collect())).toHaveLength(1);
});
