import { execFileSync } from "node:child_process";
import { nativeDeploymentArguments } from "./deployRequest";

// Push committed branch contents. GitHub Actions coordinates the release.
const args = nativeDeploymentArguments(process.argv.slice(2));
execFileSync("git", args, { stdio: "inherit" });
console.log(
  "Branch pushed. Track the release under Actions in your deployment repository. An unchanged branch does not trigger a release; rerun the Actions workflow for retries.",
);
