import { execFileSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { readRegistry } from "../../worker/src/deploymentEnvironment";
import {
  releaseEnvironment,
  assertReleaseContext,
  verifyProductionPromotion,
} from "./releasePolicy";
import { assertBaseline, readStagingPlan } from "./stagingPlan";
import { gitFrontend } from "./releaseGitFrontend";
import { releaseCommit } from "./releaseCommit";

// Hosted releases never connect to, wake, drain, install or restart a user's
// machine. Runner publication and owner-controlled activation are independent.
async function main() {
  const commit = releaseCommit(
    process.env.SOFTBOX_RELEASE_SHA ?? process.env.GITHUB_SHA ?? "",
  );
  const environment = releaseEnvironment(
    process.env.SOFTBOX_RELEASE_ENVIRONMENT,
  );
  assertReleaseContext(environment, process.env);
  if (environment === "production") await verifyProductionPromotion(commit);
  const plan = readStagingPlan(commit, environment);
  const target = readRegistry()[environment];
  const frontend = await gitFrontend(target, environment, commit).prepare();
  if (plan.baseline) {
    const response = await fetch(`https://${target.domain}/release.json`, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("Cannot verify the deployed baseline.");
    assertBaseline(plan, await response.json());
  }
  if (plan.mode === "none") {
    await frontend.verify();
    return;
  }
  if (plan.mode === "full") {
    const key = process.env.CONVEX_DEPLOY_KEY;
    const deployment = new URL(target.convexUrl).hostname.split(".")[0];
    if (
      !key ||
      !["dev", "prod"].some((kind) => key.startsWith(`${kind}:${deployment}|`))
    )
      throw new Error("Use the deployment-specific Convex key.");
    // Protocol 1 remains supported. Never deploy a change that needs a forced
    // runner update; advertise new capabilities through a separate release.
    try {
      execFileSync(
        "pnpm",
        ["exec", "convex", "deploy", "--yes", "--codegen", "disable"],
        {
          env: { ...process.env, CONVEX_DEPLOY_KEY: key },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 600000,
        },
      );
    } catch {
      throw new Error(
        "Convex deployment failed; provider output suppressed to protect credentials.",
      );
    }
  }
  try {
    await frontend.promote();
    await frontend.verify();
  } catch (error) {
    await frontend.restore();
    throw error;
  }
  const summary = `${environment} hosted release succeeded: ${commit}\nMode: ${plan.mode}\nUser runners were not changed.\n`;
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
}
main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Hosted release failed.",
  );
  process.exitCode = 1;
});
