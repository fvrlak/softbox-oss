import { loadEnv } from "vite";
import {
  assertLocalShellEnvironment,
  readDevelopmentRegistry,
} from "../worker/src/deploymentEnvironment";
import { developmentEnvironment } from "../worker/src/localDevelopment";

try {
  if (Number(process.versions.node.split(".")[0]) < 24)
    throw new Error("Use Node 24 or newer.");
  const loaded = { ...loadEnv("development", process.cwd(), ""), ...process.env };
  const env = loaded.SOFTBOX_LOCAL_DEV === "1" ? developmentEnvironment() : loaded;
  assertLocalShellEnvironment(env, readDevelopmentRegistry());
  if (!env.VITE_CONVEX_URL)
    throw new Error(
      "Set VITE_CONVEX_URL to your own development Convex deployment. Tests and builds do not require a running backend.",
    );
  console.log(
    env.SOFTBOX_LOCAL_DEV === "1"
      ? "Development configuration is valid. pnpm dev starts the local stack; pnpm start runs only Vite."
      : "Local shell configuration is valid. pnpm start runs Vite only; use pnpm dev for the full local stack.",
  );
} catch (error) {
  console.error(
    error instanceof Error
      ? error.message
      : "Local configuration check failed.",
  );
  process.exitCode = 1;
}
