import { describe, expect, it } from "vitest";
import {
  releaseEnvironment,
  assertReleaseContext,
  successfulStagingRun,
} from "../../hosted/daytona/releasePolicy";
describe("production promotion gate", () => {
  const commit = "a".repeat(40);
  const run = {
    head_sha: commit,
    head_branch: "staging",
    status: "completed",
    conclusion: "success",
    path: ".github/workflows/release.yml",
  };
  it("accepts only a successful staging release of the exact source", () => {
    expect(successfulStagingRun(run, commit)).toBe(true);
    for (const mismatch of [
      { head_sha: "b".repeat(40) },
      { head_branch: "main" },
      { status: "in_progress" },
      { conclusion: "failure" },
      { path: ".github/workflows/production.yml" },
    ])
      expect(successfulStagingRun({ ...run, ...mismatch }, commit)).toBe(false);
  });
  it("refuses an implicit or invalid release target", () => {
    for (const value of [undefined, "", "prod"])
      expect(() => releaseEnvironment(value)).toThrow();
    expect(releaseEnvironment("production")).toBe("production");
  });
});

it("rejects release events outside the expected repository and branch", () => {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/heads/staging",
    GITHUB_REPOSITORY: "example-org/softbox",
    SOFTBOX_RELEASE_REPOSITORY: "example-org/softbox",
  };
  expect(() => assertReleaseContext("staging", env)).not.toThrow();
  for (const change of [
    { GITHUB_REF: "refs/heads/main" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REPOSITORY: "other/repo" },
    { GITHUB_ACTIONS: "false" },
  ])
    expect(() =>
      assertReleaseContext("staging", { ...env, ...change }),
    ).toThrow();
  expect(() =>
    assertReleaseContext("production", {
      ...env,
      GITHUB_REF: "refs/heads/main",
    }),
  ).not.toThrow();
});
