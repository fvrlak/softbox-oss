import type { EnvironmentName } from "../../worker/src/deploymentEnvironment";

export function releaseEnvironment(value: string | undefined): EnvironmentName {
  if (value !== "staging" && value !== "production")
    throw new Error("Select an explicit release environment.");
  return value;
}

export function successfulStagingRun(run: any, commit: string): boolean {
  return (
    run.head_sha === commit &&
    run.head_branch === "staging" &&
    run.status === "completed" &&
    run.conclusion === "success" &&
    run.path === ".github/workflows/release.yml"
  );
}

export function assertReleaseContext(
  environment: EnvironmentName,
  env: NodeJS.ProcessEnv,
) {
  const branch = environment === "production" ? "main" : "staging";
  if (
    env.GITHUB_ACTIONS !== "true" ||
    !["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME ?? "") ||
    env.GITHUB_REF !== `refs/heads/${branch}` ||
    !env.SOFTBOX_RELEASE_REPOSITORY ||
    env.GITHUB_REPOSITORY !== env.SOFTBOX_RELEASE_REPOSITORY
  )
    throw new Error(
      `Release requires ${branch} in the Softbox GitHub Actions workflow.`,
    );
}

export async function verifyProductionPromotion(commit: string) {
  assertReleaseContext("production", process.env);
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !token)
    throw new Error("GitHub staging verification credentials are required.");
  const response = await fetch(
    `https://api.github.com/repos/${repository}/actions/workflows/release.yml/runs?head_sha=${commit}&status=success&per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error("Cannot verify the staging release.");
  const data = (await response.json()) as { workflow_runs: any[] };
  const run = data.workflow_runs.find((run) =>
    successfulStagingRun(run, commit),
  );
  if (!run)
    throw new Error("This exact commit has no successful staging release.");
  console.log(`Verified successful staging run ${run.id} for ${commit}.`);
}
