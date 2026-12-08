import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { developmentEnvironment } from "../src/localDevelopment";

const roots: string[] = [];
function fixture(extra = "") {
  const root = mkdtempSync(join(tmpdir(), "softbox-local-dev-"));
  roots.push(root);
  mkdirSync(join(root, ".softbox"));
  writeFileSync(
    join(root, ".softbox/environments.json"),
    JSON.stringify({
      staging: {
        sandboxId: "stage",
        convexUrl: "https://stage.convex.cloud",
        domain: "staging.softbox.ai",
      },
      production: {
        sandboxId: "prod",
        convexUrl: "https://prod.convex.cloud",
        domain: "app.softbox.ai",
      },
    }),
  );
  writeFileSync(
    join(root, ".env.local"),
    "CONVEX_URL=https://prod.convex.cloud\nSOFTBOX_ENVIRONMENT=production\nWORKOS_API_KEY=hosted-secret\n",
  );
  writeFileSync(
    join(root, ".env.development.local"),
    `CONVEX_DEPLOYMENT=dev:development\nCONVEX_URL=https://development.convex.cloud\nVITE_CONVEX_URL=https://development.convex.cloud\n${extra}`,
  );
  return root;
}
afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => rmSync(root, { recursive: true, force: true })),
);
describe("local development isolation", () => {
  it("ignores hosted files and inherited provider credentials", () => {
    const env = developmentEnvironment(fixture(), {
      PATH: "/bin",
      HOME: "/home/developer",
      CONVEX_URL: "https://prod.convex.cloud",
      SOFTBOX_ENVIRONMENT: "production",
      WORKOS_API_KEY: "secret",
      DAYTONA_API_KEY: "secret",
      OPENAI_API_KEY: "secret",
    });
    expect(env.CONVEX_URL).toBe("https://development.convex.cloud");
    expect(env.REDIS_URL).toBe("redis://127.0.0.1:16379");
    expect(env.HOME).toBe("/home/developer");
    for (const key of [
      "SOFTBOX_ENVIRONMENT",
      "WORKOS_API_KEY",
      "DAYTONA_API_KEY",
      "OPENAI_API_KEY",
    ])
      expect(env[key]).toBeUndefined();
  });
  it.each(["stage", "prod"])(
    "rejects the registered %s database even when labelled dev",
    (name) => {
      expect(() =>
        developmentEnvironment(
          fixture(
            `CONVEX_DEPLOYMENT=dev:${name}\nCONVEX_URL=https://${name}.convex.cloud\nVITE_CONVEX_URL=https://${name}.convex.cloud\n`,
          ),
        ),
      ).toThrow(/staging or production/);
    },
  );
  it.each([
    "CONVEX_DEPLOYMENT=prod:development",
    "CONVEX_URL=https://other.convex.cloud",
    "SOFTBOX_ENVIRONMENT=staging",
    "WORKOS_CLIENT_ID=hosted",
    "CONVEX_DEPLOY_KEY=secret",
    "VITE_WORKOS_AUTH=1",
  ])("rejects mismatched or hosted configuration: %s", (setting) => {
    expect(() => developmentEnvironment(fixture(setting))).toThrow();
  });
  it("accepts an AI key explicitly configured for development", () => {
    expect(
      developmentEnvironment(fixture("OPENAI_API_KEY=development-key"))
        .OPENAI_API_KEY,
    ).toBe("development-key");
  });
});
