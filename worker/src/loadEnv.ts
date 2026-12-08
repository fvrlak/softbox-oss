import { config } from "dotenv";

import { assertDevelopmentEnvironment } from "./localDevelopment";
if (process.env.SOFTBOX_LOCAL_DEV === "1") {
  assertDevelopmentEnvironment(process.env);
} else {
  config({ path: ".env.local", quiet: true });
  config({ path: ".env", quiet: true });
}

// The registry protects local workers too, without loading deployment credentials.
import { existsSync } from "node:fs";
import { assertWorkerEnvironment, readRegistry } from "./deploymentEnvironment";
assertWorkerEnvironment(
  process.env,
  existsSync(".softbox/environments.json") ? readRegistry() : undefined,
);
