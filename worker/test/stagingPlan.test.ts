import { describe, expect, it, vi } from "vitest";
import {
  assertBaseline,
  chooseStagingPlan,
  type ReleaseManifest,
} from "../../hosted/daytona/stagingPlan";
const commit = "c".repeat(40);
const baseline: ReleaseManifest = {
  releaseFormat: 3,
  environment: "staging",
  commit: "b".repeat(40),
};
describe("release component selection", () => {
  it.each(["staging", "production"] as const)(
    "skips backend work for frontend changes in %s",
    (environment) => {
      const diff = vi.fn(() => [
        "shell/src/App.tsx",
        "public/icon.svg",
        "api/softbox.ts",
        ".gitignore",
      ]);
      expect(
        chooseStagingPlan(
          commit,
          { ...baseline, environment },
          diff,
          environment,
        ).mode,
      ).toBe("frontend");
      expect(diff).toHaveBeenCalledWith(baseline.commit, commit);
    },
  );
  it.each([
    "worker/src/jobs.ts",
    "worker/src/shared/liveApp.ts",
    "convex/schema.ts",
    "package.json",
    "pnpm-lock.yaml",
    ".npmrc",
    "hosted/daytona/release.ts",
    ".github/workflows/staging.yml",
    "AGENTS.md",
    "apps/snake/src/App.tsx",
    "docs/runtime.ts",
    "unknown-file",
  ])("fully deploys changes to %s", (file) => {
    expect(
      chooseStagingPlan(commit, baseline, () => ["shell/src/App.tsx", file])
        .mode,
    ).toBe("full");
  });
  it("publishes docs-only commits so their exact SHA can be promoted", () => {
    expect(
      chooseStagingPlan(commit, baseline, () => [
        "docs/staging-releases.md",
        "README.md",
      ]).mode,
    ).toBe("frontend");
  });
  it.each([
    null,
    {},
    { commit: baseline.commit, environment: "staging" },
    { ...baseline, environment: "production" },
    { ...baseline, releaseFormat: 2, runtimeCommit: "bad" },
  ])("fails closed for unknown or foreign baselines", (value) => {
    expect(chooseStagingPlan(commit, value, () => []).mode).toBe("full");
  });
  it("accepts the prior release manifest during migration", () => {
    expect(
      chooseStagingPlan(
        commit,
        { ...baseline, releaseFormat: 2, runtimeCommit: "a".repeat(40) },
        () => ["public/favicon.png"],
      ).mode,
    ).toBe("frontend");
  });
  it("fully deploys missing or divergent history", () => {
    expect(
      chooseStagingPlan(commit, baseline, () => {
        throw Error("not ancestor");
      }).mode,
    ).toBe("full");
  });
  it("rejects a baseline changed while building a candidate", () => {
    const plan = chooseStagingPlan(commit, baseline, () => [
      "shell/src/App.tsx",
    ]);
    expect(() => assertBaseline(plan, baseline)).not.toThrow();
    for (const change of [
      { commit },
      { environment: "production" },
      { releaseFormat: 1 },
    ])
      expect(() => assertBaseline(plan, { ...baseline, ...change })).toThrow();
  });
});

it("does not redeploy an unchanged commit", () => {
  expect(chooseStagingPlan(baseline.commit, baseline, () => []).mode).toBe(
    "none",
  );
});
