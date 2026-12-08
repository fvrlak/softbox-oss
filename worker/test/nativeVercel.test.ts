// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  nativeBuildConfiguration,
  nativeCheckEnvironment,
  assertStagingCommit,
} from "../../hosted/daytona/releaseNativePolicy";
import { validateRegistry } from "../src/deploymentEnvironment";

const registry = validateRegistry(
  JSON.parse(readFileSync("hosted/daytona/release-environments.json", "utf8")),
);
const commit = "a".repeat(40);
function env(environment: "staging" | "production"): NodeJS.ProcessEnv {
  const target = registry[environment];
  return {
    VERCEL_ENV: environment === "production" ? "production" : "preview",
    VERCEL_GIT_COMMIT_REF: environment === "production" ? "main" : "staging",
    VERCEL_GIT_COMMIT_SHA: commit,
    VERCEL_PROJECT_ID: target.vercelProjectId,
    SOFTBOX_ENVIRONMENT: environment,
    CONVEX_URL: target.convexUrl,
    VITE_CONVEX_URL: target.convexUrl,
    WORKOS_CLIENT_ID: target.workosClientId,
    WORKOS_API_KEY: "test",
    WORKOS_COOKIE_PASSWORD: "x".repeat(32),
    SOFTBOX_CONNECTION_TOKEN: "test",
    SOFTBOX_CONNECTION_ENCRYPTION_KEY: "test",
    VITE_CODEX_DESKTOP: "1",
    VITE_DAYTONA_DESKTOP: "1",
    VITE_WORKOS_AUTH: "1",
  };
}
describe("native Vercel releases", () => {
  it("does not pass hosted identity or credentials to fixture-based checks", () => {
    const checks = nativeCheckEnvironment({
      ...env("production"),
      PATH: "/bin",
      HOME: "/tmp/test",
      DAYTONA_API_KEY: "secret",
    });
    expect(checks).toEqual({ PATH: "/bin", HOME: "/tmp/test", CI: "1" });
  });
  it.each(["staging", "production"] as const)(
    "accepts isolated %s configuration",
    (environment) => {
      expect(nativeBuildConfiguration(env(environment), registry)).toEqual({
        environment,
        commit,
      });
    },
  );
  it("rejects cross-environment resources, unexpected branches and missing auth", () => {
    for (const mismatch of [
      { CONVEX_URL: registry.production.convexUrl },
      { VITE_CONVEX_URL: registry.production.convexUrl },
      { WORKOS_CLIENT_ID: registry.production.workosClientId },
      { SOFTBOX_ENVIRONMENT: "production" },
      { VERCEL_GIT_COMMIT_REF: "feature" },
      { VERCEL_ENV: "development" },
      { VERCEL_PROJECT_ID: "other" },
      { VERCEL_GIT_COMMIT_SHA: "short" },
      { WORKOS_API_KEY: "" },
      { WORKOS_COOKIE_PASSWORD: "short" },
      { VITE_WORKOS_AUTH: "0" },
    ])
      expect(() =>
        nativeBuildConfiguration({ ...env("staging"), ...mismatch }, registry),
      ).toThrow();
  });
  it("requires an exact staging commit before production", () => {
    const manifest = { releaseFormat: 3, environment: "staging", commit };
    expect(() => assertStagingCommit(manifest, commit)).not.toThrow();
    for (const value of [
      null,
      {},
      { ...manifest, environment: "production" },
      { ...manifest, commit: "b".repeat(40) },
    ])
      expect(() => assertStagingCommit(value, commit)).toThrow();
  });
});

it("loads the unbundled machine transport with native Node ESM resolution", async () => {
  const { build } = await import("esbuild");
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { execFileSync } = await import("node:child_process");
  const { pathToFileURL } = await import("node:url");
  const directory = await mkdtemp(join(tmpdir(), "softbox-native-api-"));
  try {
    await writeFile(join(directory, "package.json"), '{"type":"module"}');
    await build({ entryPoints: ["worker/src/machines/transport.ts", "worker/src/shared/operationalLimits.ts"], outbase: "worker/src", outdir: directory, platform: "node", format: "esm", bundle: false });
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", `const { publicIpv4 } = await import(${JSON.stringify(pathToFileURL(join(directory, "machines/transport.js")).href)}); if (!publicIpv4("8.8.8.8")) process.exit(1);`], { encoding: "utf8" });
    expect(output).toBe("");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
