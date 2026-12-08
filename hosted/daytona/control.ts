import { Daytona } from "@daytona/sdk";
import {
  environmentArgument,
  loadDeployment,
} from "../../worker/src/deploymentEnvironment";

const action = process.argv[2];
if (!["start", "stop", "status"].includes(action))
  throw new Error("Use start, stop or status with an explicit environment.");
const deployment = loadDeployment(environmentArgument(process.argv.slice(3)));
const sandbox = await new Daytona({
  apiKey: deployment.secrets.DAYTONA_API_KEY,
  apiUrl: deployment.secrets.DAYTONA_API_URL,
  target: deployment.secrets.DAYTONA_TARGET,
}).get(deployment.sandboxId);
if (action === "start" && sandbox.state !== "started") await sandbox.start(90);
if (action === "stop" && sandbox.state === "started") await sandbox.stop(90);
console.log(JSON.stringify({
  environment: deployment.name,
  sandboxId: sandbox.id,
  state: sandbox.state,
  autoStopMinutes: sandbox.autoStopInterval,
  convexUrl: deployment.convexUrl,
  domain: deployment.domain,
}, null, 2));
// Installation services start with the machine. Never launch an alternate
// runtime, install dependencies or change a user's selected runner release.
