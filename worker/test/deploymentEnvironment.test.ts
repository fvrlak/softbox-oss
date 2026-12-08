import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  environmentArgument,
  validateRegistry,
  assertWorkerEnvironment,
  loadDeployment,
  redactLogs,
  type EnvironmentRegistry,
} from "../src/deploymentEnvironment";

function registry(): EnvironmentRegistry {
  return {
    staging: {
      sandboxId: "stage-id",
      convexUrl: "https://stage.convex.cloud",
      domain: "staging.softbox.ai",
    },
    production: {
      sandboxId: "prod-id",
      convexUrl: "https://prod.convex.cloud",
      domain: "app.softbox.ai",
    },
  };
}
function runtime() {
  return {
    SOFTBOX_ENVIRONMENT: "staging",
    SOFTBOX_DESKTOP_SANDBOX_ID: "stage-id",
    CONVEX_URL: "https://stage.convex.cloud",
    VITE_CONVEX_URL: "https://stage.convex.cloud",
    SOFTBOX_RUNNER_CONFIG: "/etc/softbox/runner.json",
    MINIO_ACCESS_KEY_ID: "softbox",
    MINIO_SECRET_ACCESS_KEY: "private-secret",
  };
}
describe("deployment isolation", () => {
  it("requires exactly one explicit environment", () => {
    for (const args of [
      [],
      ["prod"],
      ["staging", "production"],
      ["staging", "--force"],
    ])
      expect(() => environmentArgument(args)).toThrow();
    expect(environmentArgument(["--", "staging"])).toBe("staging");
  });
  it("requires both targets and rejects shared infrastructure", () => {
    expect(() => validateRegistry({ staging: registry().staging })).toThrow();
    for (const field of [
      "sandboxId",
      "convexUrl",
      "workosClientId",
    ] as const) {
      const config = registry();
      if (field === "sandboxId" || field === "convexUrl")
        config.staging[field] = config.production[field];
      else config.staging[field] = config.production[field] = "shared";
      expect(() => validateRegistry(config)).toThrow(/different/);
    }
  });
  it("allows one Vercel project while keeping backend identities separate", () => {
    const config = registry();
    config.staging.vercelProjectId = config.production.vercelProjectId = "shared-project";
    expect(() => validateRegistry(config)).not.toThrow();
  });
  it("rejects URL aliases, trailing slashes, credentials and wrong domains", () => {
    for (const convexUrl of [
      "https://prod.convex.cloud/",
      "https://user:password@stage.convex.cloud",
      "https://STAGE.convex.cloud",
      "https://stage.convex.cloud?test=1",
      "http://stage.convex.cloud",
    ]) {
      const config = registry();
      config.staging.convexUrl = convexUrl;
      expect(() => validateRegistry(config)).toThrow();
    }
    const config = registry();
    config.staging.domain = "app.softbox.ai";
    expect(() => validateRegistry(config)).toThrow();
  });
  it("blocks local and staging workers against production", () => {
    expect(() =>
      assertWorkerEnvironment(
        { CONVEX_URL: registry().production.convexUrl },
        registry(),
      ),
    ).toThrow(/local worker/);
    expect(() =>
      assertWorkerEnvironment(
        { ...runtime(), CONVEX_URL: registry().production.convexUrl },
        registry(),
      ),
    ).toThrow();
    expect(() =>
      assertWorkerEnvironment({ SOFTBOX_ENVIRONMENT: "production" }),
    ).toThrow(/portable runner/);
    expect(() => assertWorkerEnvironment(runtime(), registry())).not.toThrow();
  });
  it("accepts portable VPS or Daytona workers without a global sandbox flag", () => {
    for (const name of ["staging", "production"] as const) {
      expect(() => assertWorkerEnvironment({
        SOFTBOX_ENVIRONMENT: name,
        SOFTBOX_RUNNER_CONFIG: "/etc/softbox/runner.json",
        CONVEX_URL: registry()[name].convexUrl,
        VITE_CONVEX_URL: registry()[name].convexUrl,
      }, registry())).not.toThrow();
    }
    expect(() => assertWorkerEnvironment({ CONVEX_URL: registry().staging.convexUrl }, registry()))
      .toThrow("local worker");
  });
  it("never falls back to legacy state or generic process credentials", () => {
    const root = mkdtempSync(join(tmpdir(), "softbox-env-"));
    const original = process.env.DAYTONA_API_KEY;
    const scoped = process.env.SOFTBOX_STAGING_DAYTONA_API_KEY;
    try {
      delete process.env.SOFTBOX_STAGING_DAYTONA_API_KEY;
      process.env.DAYTONA_API_KEY = "wrong-generic-secret";
      mkdirSync(join(root, ".softbox"));
      writeFileSync(
        join(root, ".softbox/daytona-desktop.json"),
        JSON.stringify({ sandboxId: "legacy" }),
      );
      expect(() => loadDeployment("staging", root)).toThrow(/Missing/);
      writeFileSync(
        join(root, ".softbox/environments.json"),
        JSON.stringify(registry()),
      );
      expect(() => loadDeployment("staging", root)).toThrow(/DAYTONA_API_KEY/);
      writeFileSync(
        join(root, ".env.staging"),
        "DAYTONA_API_KEY=staging-secret",
      );
      writeFileSync(
        join(root, ".env.production"),
        "DAYTONA_API_KEY=production-secret",
      );
      expect(loadDeployment("staging", root).secrets.DAYTONA_API_KEY).toBe(
        "staging-secret",
      );
      process.env.SOFTBOX_STAGING_DAYTONA_API_KEY = "ci-staging-secret";
      expect(loadDeployment("staging", root).secrets.DAYTONA_API_KEY).toBe(
        "ci-staging-secret",
      );
    } finally {
      if (original === undefined) delete process.env.DAYTONA_API_KEY;
      else process.env.DAYTONA_API_KEY = original;
      if (scoped === undefined)
        delete process.env.SOFTBOX_STAGING_DAYTONA_API_KEY;
      else process.env.SOFTBOX_STAGING_DAYTONA_API_KEY = scoped;
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("redacts credentials and signed URLs from logs", () => {
    const output = redactLogs(
      "known-secret token=unknown https://preview.example/?token=signed Authorization: Bearer unregistered-bearer",
      { KEY: "known-secret" },
    );
    expect(output).not.toMatch(
      /known-secret|unknown|signed|unregistered-bearer/,
    );
  });
});
