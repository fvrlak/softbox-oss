import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "dotenv";
import {
  assertLocalShellEnvironment,
  readDevelopmentRegistry,
} from "./deploymentEnvironment";

export function assertDevelopmentEnvironment(
  env: NodeJS.ProcessEnv,
  root = process.cwd(),
) {
  assertLocalShellEnvironment(env, readDevelopmentRegistry(root));
  if (
    env.SOFTBOX_LOCAL_DEV !== "1" ||
    env.SOFTBOX_ENVIRONMENT ||
    env.WORKOS_CLIENT_ID ||
    env.CONVEX_DEPLOY_KEY
  )
    throw new Error(
      "Local development must not use hosted environment settings or deploy keys.",
    );
  const deployment = env.CONVEX_DEPLOYMENT?.match(/^dev:([a-z0-9-]+)$/)?.[1];
  if (
    !deployment ||
    env.CONVEX_URL !== `https://${deployment}.convex.cloud` ||
    env.VITE_CONVEX_URL !== env.CONVEX_URL
  )
    throw new Error(
      "Set matching CONVEX_DEPLOYMENT=dev:<name>, CONVEX_URL and VITE_CONVEX_URL in .env.development.local.",
    );
}

export function developmentEnvironment(
  root = process.cwd(),
  inherited = process.env,
): NodeJS.ProcessEnv {
  let configured: Record<string, string>;
  try {
    configured = parse(readFileSync(resolve(root, ".env.development.local")));
  } catch {
    throw new Error(
      "Copy dev/env.example to .env.development.local and select your development Convex database.",
    );
  }
  // Do not inherit provider credentials or hosted flags from the terminal or
  // .env.local. CLI authentication still uses the developer's normal home.
  const essentials = [
    "PATH",
    "HOME",
    "USER",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TERM",
    "TMPDIR",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "APPDATA",
    "SYSTEMROOT",
  ];
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    essentials.flatMap((key) =>
      inherited[key] ? [[key, inherited[key]!]] : [],
    ),
  );
  Object.assign(env, {
    VITE_WORKOS_AUTH: "0",
    VITE_DAYTONA_DESKTOP: "0",
    VITE_CODEX_DESKTOP: "0",
    VITE_RELEASE_SHA: "",
    ...configured,
    SOFTBOX_LOCAL_DEV: "1",
    VITE_LOCAL_DEV: "1",
    SOFTBOX_RUNTIME_ROOT: root,
    SOFTBOX_WORKER_STATUS_FILE: resolve(root, ".softbox/dev/worker-status.json"),
    SOFTBOX_WORKSPACE_ROOT: root,
    REDIS_URL: "redis://127.0.0.1:16379",
    BULLMQ_QUEUE_NAME: "softbox-dev",
    ARTIFACT_STORAGE_PROVIDER: "minio",
    MINIO_S3_API: "http://127.0.0.1:19000/softbox-artifacts",
    MINIO_PUBLIC_DEVELOPMENT_URL: "/artifacts",
    AGENT_COMMAND: "codex",
  });
  assertDevelopmentEnvironment(env, root);
  return env;
}
