import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { releaseCommit } from "./releaseCommit";
import { releaseEnvironment } from "./releasePolicy";
import { chooseStagingPlan, committedChanges } from "./stagingPlan";
const environment = releaseEnvironment(process.env.SOFTBOX_RELEASE_ENVIRONMENT);
if (
  environment === "staging" &&
  process.env.GITHUB_REF !== "refs/heads/staging"
)
  throw new Error("Staging requires the staging branch.");
const commit = releaseCommit(
  process.env.SOFTBOX_RELEASE_SHA ?? process.env.GITHUB_SHA ?? "",
);
const domain =
  environment === "staging" ? "staging.softbox.ai" : "app.softbox.ai";
let baseline: unknown = null;
try {
  const response = await fetch(`https://${domain}/release.json`, {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.ok) baseline = await response.json();
} catch {
  /* An unknown baseline requires the full path. */
}
const plan = chooseStagingPlan(
  commit,
  process.env.SOFTBOX_FORCE_FULL === "true" ? null : baseline,
  committedChanges,
  environment,
);
mkdirSync(".softbox", { recursive: true });
writeFileSync(".softbox/release-plan.json", JSON.stringify(plan));
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, `mode=${plan.mode}\n`);
console.log(`${environment} release mode: ${plan.mode}`);
