import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { vpsLogin, vpsEndpoint } from "../../src/machines/vpsInput";
import { vpsInstallScript, vpsPaths } from "../../src/machines/vpsInstall";
const input = {
  host: "34.78.194.7",
  port: 22,
  username: "root",
  auth: "password",
  secret: "private-password",
};
it("accepts only literal public IPv4 targets and bounds SSH credentials", () => {
  expect(vpsLogin(input)).toEqual(input);
  expect(vpsEndpoint(input.host)).toBe("https://34-78-194-7.sslip.io");
  for (const host of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "100.100.100.200",
    "192.168.1.2",
    "::1",
    "example.com",
    "34.78.194.7;id",
    "0177.0.0.1",
  ])
    expect(() => vpsLogin({ ...input, host })).toThrow("public IPv4");
  for (const extra of [
    { port: -1 },
    { port: 22.5 },
    { username: "root;id" },
    { secret: "" },
    { secret: "x".repeat(16001) },
    { secret: "one\ntwo" },
  ])
    expect(() => vpsLogin({ ...input, ...extra })).toThrow();
});
it("builds a syntactically valid, isolated installation script from only trusted package metadata", () => {
  const args = {
    installation: "a".repeat(32),
    host: input.host,
    generation: 1,
    packageUrl:
      "https://example.convex.cloud/api/storage/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    packageHash: "b".repeat(64),
  };
  const script = vpsInstallScript(args);
  execFileSync("sh", ["-n"], { input: script });
  expect(script).toContain(vpsPaths(args.installation).root);
  expect(script).not.toContain(input.secret);
  expect(script).not.toContain("docker rm");
  expect(script).toContain("sha256sum -c");
  expect(() =>
    vpsInstallScript({ ...args, packageUrl: "https://evil.test/a;id" }),
  ).toThrow("Invalid release");
  expect(() => vpsPaths("../root")).toThrow();
});
it("reports a failed build to the polling directory after changing into the package directory", () => {
  const directory = mkdtempSync(join(tmpdir(), "vps-installer-failure-"));
  try {
    mkdirSync(join(directory, "package"));
    const installation = "a".repeat(32);
    const script = vpsInstallScript({
      installation,
      host: input.host,
      generation: 1,
      packageUrl:
        "https://example.convex.cloud/api/storage/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      packageHash: "b".repeat(64),
    });
    // Exercise the generated bootstrap's real lock/error trap without running
    // package installation or Docker against the test host.
    const prelude = script
      .split("failure=platform")[0]
      .replaceAll(vpsPaths(installation).directory, directory);
    expect(() =>
      execFileSync("sh", [], {
        input: prelude + "cd package\nfailure=build\nfalse\n",
        stdio: ["pipe", "pipe", "pipe"],
      }),
    ).toThrow();
    expect(readFileSync(join(directory, "failed"), "utf8")).toBe("build");
    expect(existsSync(join(directory, "package", "failed"))).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
