import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { releaseEnvironment, assertReleaseContext } from "./releasePolicy";
import { nativeCheckEnvironment } from "./releaseNativePolicy";
import { releaseCommit } from "./releaseCommit";
import { readRegistry } from "../../worker/src/deploymentEnvironment";
import { readStagingPlan } from "./stagingPlan";

const environment = releaseEnvironment(process.env.SOFTBOX_RELEASE_ENVIRONMENT);
assertReleaseContext(environment, process.env);
const commit = releaseCommit(process.env.GITHUB_SHA ?? "");
mkdirSync(".softbox", { recursive: true });
copyFileSync(
  "hosted/daytona/release-environments.json",
  ".softbox/environments.json",
);
const target = readRegistry()[environment];
// Only credentials from the selected GitHub Environment reach its loader.
for (const key of ["CONVEX_DEPLOY_KEY"]) {
  if (process.env[key])
    process.env[`SOFTBOX_${environment.toUpperCase()}_${key}`] =
      process.env[key];
}
await import("./planStaging");
const plan = readStagingPlan(commit, environment);
if (plan.mode === "full") {
  writeFileSync(
    "public/release.json",
    JSON.stringify({ releaseFormat: 3, commit, environment }),
  );
  execFileSync("pnpm", ["build:shell"], {
    stdio: "inherit",
    env: {
      ...nativeCheckEnvironment(process.env),
      VITE_CONVEX_URL: target.convexUrl,
      VITE_WORKOS_AUTH: "1",
      VITE_CODEX_DESKTOP: "1",
      VITE_DAYTONA_DESKTOP: "1",
      VITE_RELEASE_SHA: environment === "staging" ? commit : "",
    },
  });
}
await import("./release");
