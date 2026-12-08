import type { DeploymentEnvironment } from "../../worker/src/deploymentEnvironment";

export function nativeCheckEnvironment(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  // Unit tests use fixtures, never hosted credentials or production identity.
  const allowed = new Set([
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "LANG",
    "LC_ALL",
  ]);
  return {
    ...Object.fromEntries(
      Object.entries(env).filter(([key]) => allowed.has(key)),
    ),
    CI: "1",
  };
}

export function nativeBuildConfiguration(
  env: NodeJS.ProcessEnv,
  registry: Record<"staging" | "production", DeploymentEnvironment>,
) {
  const environment =
    env.VERCEL_ENV === "production" ? "production" : "staging";
  const branch = environment === "production" ? "main" : "staging";
  const target = registry[environment];
  if (
    !["preview", "production"].includes(env.VERCEL_ENV ?? "") ||
    env.VERCEL_GIT_COMMIT_REF !== branch ||
    env.VERCEL_PROJECT_ID !== target.vercelProjectId ||
    env.SOFTBOX_ENVIRONMENT !== environment ||
    env.CONVEX_URL !== target.convexUrl ||
    env.VITE_CONVEX_URL !== target.convexUrl ||
    env.WORKOS_CLIENT_ID !== target.workosClientId
  )
    throw new Error(
      "Vercel branch, project and environment configuration must match.",
    );
  const commit = env.VERCEL_GIT_COMMIT_SHA ?? "";
  if (!/^[a-f0-9]{40}$/.test(commit))
    throw new Error("Missing Vercel Git commit SHA.");
  for (const key of [
    "WORKOS_API_KEY",
    "WORKOS_COOKIE_PASSWORD",
    "SOFTBOX_CONNECTION_TOKEN",
    "SOFTBOX_CONNECTION_ENCRYPTION_KEY",
  ]) {
    if (!env[key]) throw new Error(`Missing hosted configuration: ${key}.`);
  }
  if (env.WORKOS_COOKIE_PASSWORD!.length < 32)
    throw new Error(
      "WorkOS cookie password must contain at least 32 characters.",
    );
  for (const key of [
    "VITE_CODEX_DESKTOP",
    "VITE_DAYTONA_DESKTOP",
    "VITE_WORKOS_AUTH",
  ]) {
    if (env[key] !== "1")
      throw new Error(`Missing hosted frontend flag: ${key}.`);
  }
  return { environment, commit };
}

export function assertStagingCommit(manifest: unknown, commit: string) {
  const value = manifest as Record<string, unknown> | null;
  if (
    value?.releaseFormat !== 3 ||
    value.environment !== "staging" ||
    value.commit !== commit
  )
    throw new Error(
      "Production requires this exact commit to be live on staging first. Fast-forward main to the tested staging commit.",
    );
}
