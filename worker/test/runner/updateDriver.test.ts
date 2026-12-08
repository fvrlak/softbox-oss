import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createUpdateDriver } from "../../src/runner/updateDriver";
import { durableJson } from "../../src/runner/updateState";
import type { RunnerConfig } from "../../src/runner/config";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "softbox-update-driver-"));
  roots.push(root);
  for (const path of [
    "config",
    "releases",
    "workspaces/app_a",
    "artifacts/app_a",
    "volumes/app_a",
    "credentials",
  ])
    await mkdir(join(root, path), { recursive: true });
  const protectedFiles = [
    "workspaces/app_a/source.ts",
    "artifacts/app_a/manifest.json",
    "volumes/app_a/data.sqlite",
    "credentials/machine.json",
  ];
  for (const path of protectedFiles)
    await writeFile(join(root, path), `untouched ${path}`);
  const snapshot = () =>
    Promise.all(
      protectedFiles.map((path) => readFile(join(root, path), "utf8")),
    );
  const oldImage = `sha256:${"a".repeat(64)}`,
    newImage = `sha256:${"b".repeat(64)}`;
  const config: RunnerConfig = {
    root,
    format: 1,
    provider: "vps",
    runnerVersion: "7.0.0",
    toolchainImage: oldImage,
    registryHosts: ["registry.npmjs.org"],
  };
  const configPath = join(root, "config/runner.json");
  await durableJson(configPath, config);
  await durableJson(join(root, "config/updater.json"), {
    format: 1,
    publicKey: "test",
    port: 4173,
  });
  const tokenPath = join(root, "gateway-token");
  await writeFile(tokenPath, "local-capability");
  const name = `softbox-runner-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`;
  let container: any = {
    Image: oldImage,
    State: { Running: true, StartedAt: "first" },
    Config: {
      Labels: {
        "ai.softbox.runner-root": root,
        "ai.softbox.runner-version": "7.0.0",
      },
    },
  };
  const docker = vi.fn(async (args: string[]) => {
    if (args[0] === "info") return "28.3.3";
    if (args[0] === "image")
      return JSON.stringify([
        { Id: args[2], Os: "linux", Architecture: "amd64" },
      ]);
    if (args[0] === "ps") return container ? "id" : "";
    if (args[0] === "inspect") return JSON.stringify([container]);
    if (args[0] === "stop") {
      container.State.Running = false;
      return "";
    }
    if (args[0] === "rm") {
      container = null;
      return "";
    }
    if (args[0] === "run") {
      const labels = Object.fromEntries(
        args.flatMap((arg, i) =>
          arg === "--label" ? [args[i + 1].split("=")] : [],
        ),
      );
      container = {
        Image: args.at(-1),
        State: { Running: true, StartedAt: "second" },
        Config: { Labels: labels },
      };
      return "id";
    }
    throw new Error(`Unexpected Docker operation: ${args[0]}`);
  });
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    expect((init!.headers as Record<string, string>).Authorization).toBe(
      "Bearer local-capability",
    );
    return new Response(
      JSON.stringify({ ready: true, drained: true, runnerVersion: "7.0.1" }),
    );
  });
  const { driver } = await createUpdateDriver(configPath, {
    docker,
    fetch: request,
    gatewayTokenPath: tokenPath,
  });
  return {
    driver,
    docker,
    snapshot,
    config,
    root,
    configPath,
    oldImage,
    newImage,
    name,
    changeOwner: () => {
      container.Config.Labels["ai.softbox.runner-root"] = "/somebody-else";
    },
  };
}
it("replaces only the labeled coordinator, preserves real files, and restores the exact prior config", async () => {
  const f = await fixture();
  const before = await f.snapshot();
  const installed = await f.driver.installed();
  const next = {
    ...f.config,
    runnerVersion: "7.0.1",
    toolchainImage: f.newImage,
  };
  await f.driver.replace(f.newImage, next);
  expect(
    f.docker.mock.calls
      .filter(([args]) => ["stop", "rm"].includes(args[0]))
      .map(([args]) => args),
  ).toEqual([
    ["stop", "--timeout", "-1", f.name],
    ["rm", f.name],
  ]);
  expect(JSON.parse(await readFile(f.configPath, "utf8"))).toEqual(next);
  expect(await f.snapshot()).toEqual(before);
  // Retrying a replacement after losing its response does not restart it again.
  f.docker.mockClear();
  await f.driver.replace(f.newImage, next);
  expect(
    f.docker.mock.calls.every(([args]) =>
      ["image", "ps", "inspect"].includes(args[0]),
    ),
  ).toBe(true);
  await f.driver.replace(installed.image, installed.config);
  expect(JSON.parse(await readFile(f.configPath, "utf8"))).toEqual(f.config);
  expect(await f.snapshot()).toEqual(before);
});
it("refuses another installation and never deletes an unresponsive runner", async () => {
  const f = await fixture();
  f.changeOwner();
  await expect(f.driver.replace(f.newImage, f.config)).rejects.toThrow(
    "another installation",
  );
  expect(f.docker.mock.calls.some(([args]) => args[0] === "rm")).toBe(false);
  const g = await fixture();
  const original = g.docker.getMockImplementation()!;
  g.docker.mockImplementation(async (args) => {
    if (args[0] === "stop") throw new Error("timeout");
    return original(args);
  });
  await expect(
    g.driver.replace(g.newImage, { ...g.config, runnerVersion: "7.0.1" }),
  ).rejects.toThrow("timeout");
  expect(
    g.docker.mock.calls.some(([args]) => ["rm", "run"].includes(args[0])),
  ).toBe(false);
  expect(JSON.parse(await readFile(g.configPath, "utf8"))).toEqual(g.config);
});

it("rejects images without the format-1 compatibility labels before draining or replacement", async () => {
  const f = await fixture();
  await expect(
    f.driver.prepare({
      format: 1,
      version: "7.0.1",
      commit: "a".repeat(40),
      protocol: 1,
      metadataFormat: 1,
      controllerFormat: 1,
      architecture: "linux/amd64",
      notes: "Test",
      minimumFreeBytes: 536870912,
      runnerImage: `ghcr.io/test/runner@sha256:${"b".repeat(64)}`,
      toolchainImage: `ghcr.io/test/toolchain@sha256:${"c".repeat(64)}`,
    }),
  ).rejects.toThrow("baseline");
  expect(
    f.docker.mock.calls.some(([args]) =>
      ["stop", "rm", "run"].includes(args[0]),
    ),
  ).toBe(false);
});

it("defers preparation when Docker has not finished starting", async () => {
  const f = await fixture();
  f.docker.mockRejectedValueOnce(new Error("daemon unavailable"));
  await expect(f.driver.prepare({} as never)).rejects.toThrow("Docker is temporarily unavailable");
  expect(f.docker.mock.calls).toHaveLength(1);
  expect(f.docker.mock.calls[0][0][0]).toBe("info");
});

it("retries image and boot operations during startup, but bounds the grace period", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  try {
    const f = await fixture();
    const healthyDocker = f.docker.getMockImplementation()!;
    f.docker.mockImplementation(async (args) => {
      if (args[0] === "info") return "28.3.3";
      throw new Error("Docker API not ready");
    });
    const release = {
      minimumFreeBytes: 0,
      runnerImage: f.newImage,
      toolchainImage: f.newImage,
    } as Parameters<typeof f.driver.prepare>[0];
    await expect(f.driver.prepare(release)).rejects.toThrow("Docker is temporarily unavailable");
    await expect(f.driver.boot()).rejects.toThrow("Docker is temporarily unavailable");
    clock.mockReturnValue(61_000);
    await expect(f.driver.prepare(release)).rejects.toThrow("Docker API not ready");
    await expect(f.driver.boot()).rejects.toThrow("Docker API not ready");
    f.docker.mockImplementation(healthyDocker);
    await expect(f.driver.boot()).resolves.toBe("first");
    // A later shutdown gets a fresh window even after long process uptime.
    clock.mockReturnValue(1_000_000);
    f.docker.mockRejectedValueOnce(new Error("daemon stopping"));
    await expect(f.driver.boot()).rejects.toThrow("Docker is temporarily unavailable");
    expect(f.docker.mock.calls.some(([args]) => ["stop", "rm", "run"].includes(args[0]))).toBe(false);
  } finally {
    clock.mockRestore();
  }
});
