import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runnerConfigSchema,
  appPaths,
  checkedDirectory,
} from "../../src/runner/config";
import { publicIPv4, authorized } from "../../src/runner/egress";
import { isolationFlags, mount } from "../../src/runner/docker";

describe("portable runner trust boundaries", () => {
  const config = {
    format: 1,
    provider: "vps",
    root: "/var/lib/softbox",
    runnerVersion: "test",
    toolchainImage: `sha256:${"a".repeat(64)}`,
  };
  it("requires immutable images and a dedicated normalized storage root", () => {
    expect(runnerConfigSchema.parse(config).registryHosts).toEqual([
      "registry.npmjs.org",
    ]);
    for (const patch of [
      { root: "/" },
      { root: "/tmp/../etc" },
      { root: "/tmp,a" },
      { toolchainImage: "node:latest" },
      { secret: "no" },
    ])
      expect(() => runnerConfigSchema.parse({ ...config, ...patch })).toThrow();
  });
  it("cannot select sibling apps or inject mount flags", () => {
    const parsed = runnerConfigSchema.parse(config);
    for (const id of [
      "../credentials",
      "/etc",
      "app/a",
      "app,x",
      "APP",
      "a".repeat(100),
    ])
      expect(() => appPaths(parsed, id)).toThrow();
    expect(() => mount("/tmp/a,source=/etc", "/workspace")).toThrow();
    expect(isolationFlags).toContain("--read-only");
    expect(isolationFlags).toContain("1000:1000");
    expect(isolationFlags).toContain("no-new-privileges:true");
  });
  it("rejects a workspace or ancestor redirected to private storage", async () => {
    const root = await mkdtemp(join(tmpdir(), "runner-path-"));
    try {
      await mkdir(join(root, "private"));
      await symlink(join(root, "private"), join(root, "app"));
      await expect(checkedDirectory(join(root, "app"))).rejects.toThrow();
      await mkdir(join(root, "private", "nested"));
      await expect(
        checkedDirectory(join(root, "app", "nested")),
      ).rejects.toThrow();
      await expect(checkedDirectory(join(root, "private"))).resolves.toBe(
        join(root, "private"),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("blocks private, metadata, transition and reserved destinations", () => {
    for (const ip of [
      "0.0.0.0",
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.100.100.200",
      "198.18.0.1",
      "198.51.100.2",
      "203.0.113.2",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::ffff:127.0.0.1",
      "2001:db8::1",
      "256.1.1.1",
    ])
      expect(publicIPv4(ip), ip).toBe(false);
    expect(publicIPv4("104.16.24.34")).toBe(true);
  });
  it("authenticates proxy and gateway without accepting prefixes", () => {
    expect(authorized("Bearer secret", "Bearer secret")).toBe(true);
    expect(authorized(undefined, "Bearer secret")).toBe(false);
    expect(authorized("Bearer secreT", "Bearer secret")).toBe(false);
    expect(authorized("Bearer secretmore", "Bearer secret")).toBe(false);
  });
});

describe("immutable app publication", () => {
  it("rejects replacement bytes and cross-app output", async () => {
    const { publishLocalCandidate } = await import("../../src/runner/build");
    const { readFile } = await import("node:fs/promises");
    const root = await mkdtemp(join(tmpdir(), "runner-publication-"));
    const config = runnerConfigSchema.parse({
      format: 1,
      provider: "vps",
      root,
      runnerVersion: "test",
      toolchainImage: `sha256:${"a".repeat(64)}`,
    });
    const result = {
      manifest: { version: 1 },
      artifacts: [
        {
          key: "apps/app_fixture/shared/entry.js",
          body: Buffer.from("original"),
          contentType: "application/javascript",
        },
      ],
    } as any;
    try {
      await publishLocalCandidate(config, "app_fixture", result);
      await publishLocalCandidate(config, "app_fixture", result);
      await expect(
        publishLocalCandidate(config, "app_fixture", {
          ...result,
          artifacts: [
            { ...result.artifacts[0], body: Buffer.from("replacement") },
          ],
        }),
      ).rejects.toThrow("immutable");
      await expect(
        publishLocalCandidate(config, "app_fixture", {
          ...result,
          artifacts: [
            { ...result.artifacts[0], key: "apps/app_sibling/shared/entry.js" },
          ],
        }),
      ).rejects.toThrow("app");
      expect(
        await readFile(
          join(root, "artifacts/app_fixture/frontend/shared/entry.js"),
          "utf8",
        ),
      ).toBe("original");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
