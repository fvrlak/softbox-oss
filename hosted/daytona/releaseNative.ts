import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { validateRegistry } from "../../worker/src/deploymentEnvironment";
import {
  assertStagingCommit,
  nativeBuildConfiguration,
} from "./releaseNativePolicy";

const registry = validateRegistry(
  JSON.parse(readFileSync("hosted/daytona/release-environments.json", "utf8")),
);
const { environment, commit } = nativeBuildConfiguration(process.env, registry);
if (environment === "production") {
  const origin = `https://${registry.staging.domain}`;
  const response = await fetch(`${origin}/release.json`, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    throw new Error("Cannot verify the staging release before production.");
  assertStagingCommit(await response.json(), commit);
  const session = await fetch(`${origin}/api/session`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (
    session.status !== 401 ||
    ((await session.json()) as { error?: string }).error !==
      "Sign in to Softbox."
  )
    throw new Error("Staging authentication smoke check failed.");
}
// GitHub Actions checks the code before requesting this build.
writeFileSync(
  "public/release.json",
  JSON.stringify({ releaseFormat: 3, commit, environment }),
);
execFileSync("pnpm", ["build:shell"], {
  stdio: "inherit",
  env: {
    ...process.env,
    VITE_RELEASE_SHA: environment === "staging" ? commit : "",
  },
});
execFileSync(process.execPath, ["hosted/runner/publishPackage.mjs"], { stdio: "inherit" });
