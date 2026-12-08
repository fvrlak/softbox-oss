import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { EnvironmentName } from "../../worker/src/deploymentEnvironment";

export type ReleaseManifest = {
  releaseFormat: 2 | 3;
  environment: EnvironmentName;
  commit: string;
  // Version 2 included the runtime SHA. Frontend builds only identify
  // frontend source; authenticated /healthz identifies the running worker.
  runtimeCommit?: string;
};
export type StagingPlan = {
  commit: string;
  environment: EnvironmentName;
  mode: "full" | "frontend" | "none";
  baseline: ReleaseManifest | null;
};
const sha = /^[a-f0-9]{40}$/;
export function isReleaseManifest(value: unknown): value is ReleaseManifest {
  const v = value as ReleaseManifest | null;
  return Boolean(
    v &&
    [2, 3].includes(v.releaseFormat) &&
    ["staging", "production"].includes(v.environment) &&
    sha.test(v.commit) &&
    (v.releaseFormat === 3 || sha.test(v.runtimeCommit ?? "")),
  );
}
export function documentationOnly(file: string) {
  return (
    /^docs\/.*\.(?:md|txt|png|jpe?g|svg|webp|gif|pdf)$/.test(file) ||
    ["README.md", "SETUP.md", "dev-plan.md", "plan.md"].includes(file)
  );
}
export function frontendOnly(file: string) {
  return (
    file.startsWith("shell/") ||
    file.startsWith("public/") ||
    file.startsWith("api/") ||
    file === "vercel.json" ||
    file === ".gitignore"
  );
}
export function chooseStagingPlan(
  commit: string,
  baseline: unknown,
  changes: (from: string, to: string) => string[],
  environment: EnvironmentName = "staging",
): StagingPlan {
  if (!sha.test(commit)) throw new Error("A full commit SHA is required.");
  const full: StagingPlan = {
    commit,
    environment,
    mode: "full",
    baseline: null,
  };
  if (!isReleaseManifest(baseline) || baseline.environment !== environment)
    return full;
  try {
    // Every published frontend passed backend coordination. Comparing its
    // source to the candidate also works across consecutive frontend releases.
    const files = changes(baseline.commit, commit);
    if (files.some((file) => !frontendOnly(file) && !documentationOnly(file)))
      return full;
    return {
      commit,
      environment,
      // Publish even docs-only commits so main can promote the exact staging SHA.
      mode: baseline.commit === commit ? "none" : "frontend",
      baseline,
    };
  } catch {
    return full;
  }
}
export function committedChanges(from: string, to: string) {
  if (!sha.test(from) || !sha.test(to)) throw new Error("Invalid commit.");
  execFileSync("git", ["merge-base", "--is-ancestor", from, to], {
    stdio: "pipe",
  });
  return execFileSync(
    "git",
    ["diff", "--no-renames", "--name-only", "-z", from, to],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
}
export function readStagingPlan(
  commit: string,
  environment: EnvironmentName = "staging",
): StagingPlan {
  const path = ".softbox/release-plan.json";
  if (!existsSync(path)) throw new Error("Plan the release before deploying.");
  const saved = JSON.parse(readFileSync(path, "utf8")) as StagingPlan;
  const verified = chooseStagingPlan(
    commit,
    saved.baseline,
    committedChanges,
    environment,
  );
  if (
    saved.commit !== commit ||
    saved.environment !== environment ||
    saved.mode !== verified.mode
  )
    throw new Error("Release plan does not match committed source.");
  return verified;
}
export function assertBaseline(plan: StagingPlan, current: unknown) {
  if (
    !plan.baseline ||
    !isReleaseManifest(current) ||
    current.environment !== plan.environment ||
    current.commit !== plan.baseline.commit
  )
    throw new Error(
      "The deployed baseline changed after planning; rerun the release.",
    );
}
