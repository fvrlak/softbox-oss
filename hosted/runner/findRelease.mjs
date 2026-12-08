import { readFile, writeFile, appendFile } from "node:fs/promises";
import { ConvexHttpClient } from "convex/browser";
const version = process.env.SOFTBOX_RUNNER_VERSION;
if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(version || ""))
  throw new Error("Invalid version.");
const registry = JSON.parse(
  await readFile("hosted/daytona/release-environments.json", "utf8"),
);
const client = new ConvexHttpClient(registry.staging.convexUrl);
const existing = await client.query("runnerUpdates:published", { version });
if (existing) {
  if (JSON.parse(existing.payload).commit !== process.env.GITHUB_SHA)
    throw new Error(
      "This version belongs to another commit. Choose a new version.",
    );
  await writeFile(".softbox/runner-release.json", JSON.stringify(existing));
}
if (process.env.SOFTBOX_RELEASE_ENVIRONMENT === "production" && !existing)
  throw new Error("Publish this runner on staging first.");
await appendFile(process.env.GITHUB_OUTPUT, `build=${!existing}\n`);
