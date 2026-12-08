// @vitest-environment node
import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertLocalShellEnvironment,
  readDevelopmentRegistry,
} from "../src/deploymentEnvironment";
import { nativeDeploymentArguments } from "../../hosted/daytona/deployRequest";
import registry from "../../hosted/daytona/release-environments.json";

describe("local development isolation", () => {
  it.each(Object.values(registry).map((target) => target.convexUrl))(
    "refuses hosted data at %s, including noncanonical URLs",
    (url) => {
      for (const suffix of ["", "/", "/path"])
        expect(() =>
          assertLocalShellEnvironment(
            { VITE_CONVEX_URL: url + suffix },
            registry,
          ),
        ).toThrow("development Convex");
    },
  );
  it("allows a separate development backend or the configuration help screen", () => {
    for (const url of [
      undefined,
      "http://127.0.0.1:3210",
      "https://my-development.convex.cloud",
    ])
      expect(() =>
        assertLocalShellEnvironment({ VITE_CONVEX_URL: url }, registry),
      ).not.toThrow();
  });
  it("does not enable hosted runtime controls on a local shell", () => {
    for (const flag of ["VITE_WORKOS_AUTH", "VITE_DAYTONA_DESKTOP"])
      expect(() =>
        assertLocalShellEnvironment({ [flag]: "1" }, registry),
      ).toThrow("hosted domain");
  });
  it("uses an explicitly configured or checked-in registry", () => {
    const root = mkdtempSync(join(tmpdir(), "softbox-registry-"));
    try {
      mkdirSync(join(root, "hosted/daytona"), { recursive: true });
      writeFileSync(
        join(root, "hosted/daytona/release-environments.json"),
        JSON.stringify(registry),
      );
      expect(readDevelopmentRegistry(root)).toEqual(registry);
      mkdirSync(join(root, ".softbox"));
      const configured = {
        ...registry,
        production: {
          ...registry.production,
          convexUrl: "https://another-production.convex.cloud",
        },
      };
      writeFileSync(
        join(root, ".softbox/environments.json"),
        JSON.stringify(configured),
      );
      expect(readDevelopmentRegistry(root)).toEqual(configured);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
describe("commit-based deployment entry point", () => {
  it("pushes only the selected committed branch for Vercel", () => {
    expect(nativeDeploymentArguments(["--", "staging"])).toEqual([
      "push",
      "origin",
      "staging:staging",
    ]);
    expect(nativeDeploymentArguments(["production"])).toEqual([
      "push",
      "origin",
      "main:main",
    ]);
  });
  it.each([[], ["staging", "production"], ["staging", "--force"]])(
    "refuses implicit or ambiguous selection: %j",
    (...args) => {
      expect(() => nativeDeploymentArguments(args as string[])).toThrow();
    },
  );
});
