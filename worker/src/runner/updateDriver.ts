import { readFile, statfs } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { docker, mount } from "./docker";
import {
  readRunnerConfig,
  runnerConfigSchema,
  imageId,
  checkedDirectory,
} from "./config";
import {
  UpdateEnvironmentUnavailable,
  type UpdateDriver,
} from "./updateController";
import { durableJson, updatePath } from "./updateState";

export async function createUpdateDriver(
  configPath: string,
  options: {
    docker?: typeof docker;
    fetch?: typeof fetch;
    gatewayTokenPath?: string;
  } = {},
) {
  const runDocker = options.docker ?? docker;
  // The controller can outlive the Docker API during host shutdown, as well as
  // start before it during boot. Bound each outage, not the process lifetime.
  let dockerUnavailableSince: number | undefined;
  async function withDockerRecovery<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      dockerUnavailableSince ??= performance.now();
      if (performance.now() - dockerUnavailableSince < 60_000)
        throw new UpdateEnvironmentUnavailable("Docker is temporarily unavailable.");
      throw error;
    }
  }
  const request = options.fetch ?? fetch;
  const gatewayTokenPath =
    options.gatewayTokenPath ?? "/run/softbox/gateway-token";
  // Fixed, separately installed controller. It does not execute release scripts,
  // enumerate app directories, invoke package managers, or prune Docker storage.

  const initial = await readRunnerConfig(configPath);
  const root = initial.root;
  await checkedDirectory(join(root, "config"));
  await checkedDirectory(join(root, "releases"));
  const trust = z
    .object({
      format: z.literal(1),
      publicKey: z.string().max(2000),
      port: z.number().int().min(1024).max(65535),
    })
    .strict()
    .parse(
      JSON.parse(await readFile(join(root, "config/updater.json"), "utf8")),
    );
  const name = `softbox-runner-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`;
  async function inspect() {
    const listing = await runDocker([
      "ps",
      "-aq",
      "--filter",
      `name=^/${name}$`,
    ]);
    if (!listing) return null;
    const result = JSON.parse(await runDocker(["inspect", name]))[0];
    if (result.Config.Labels?.["ai.softbox.runner-root"] !== root)
      throw new Error("Container belongs to another installation.");
    return result;
  }
  async function health() {
    try {
      const token = (await readFile(gatewayTokenPath, "utf8")).trim();
      const response = await request(`http://127.0.0.1:${trust.port}/health`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      return response.ok
        ? ((await response.json()) as {
            ready: boolean;
            drained: boolean;
            runnerVersion: string;
          })
        : null;
    } catch {
      return null;
    }
  }
  const driver: UpdateDriver = {
    now: Date.now,
    boot: async () => {
      const boot = await withDockerRecovery(
        async () => (await inspect())?.State.StartedAt ?? "stopped",
      );
      dockerUnavailableSince = undefined;
      return boot;
    },
    installed: async () => {
      const current = await inspect();
      if (!current) throw new Error("Previous runner missing.");
      return {
        image: imageId.parse(current.Image),
        config: await readRunnerConfig(configPath),
      };
    },
    prepare: async (release) => {
      // Docker can restart containers before its API accepts requests (notably
      // under Daytona). This is not a failed release or a reason to lose a
      // persisted next-restart choice.
      await withDockerRecovery(() =>
        runDocker(["info", "--format", "{{.ServerVersion}}"], {
          timeout: 5000,
        }),
      );
      for (const path of [join(root, "releases"), "/"]) {
        const storage = await statfs(path);
        if (storage.bavail * storage.bsize < release.minimumFreeBytes)
          throw new Error("Insufficient disk space.");
      }
      // Pull-by-digest verifies registry content. Local presence is sufficient on
      // subsequent ticks, so next-restart does not repeatedly download a release.
      for (const image of [release.runnerImage, release.toolchainImage]) {
        let details;
        try {
          details = JSON.parse(await runDocker(["image", "inspect", image]))[0];
        } catch {
          await withDockerRecovery(() =>
            runDocker(["pull", image], { timeout: 600_000 }),
          );
          details = JSON.parse(
            await withDockerRecovery(() => runDocker(["image", "inspect", image])),
          )[0];
        }
        if (details.Os !== "linux" || details.Architecture !== "amd64")
          throw new Error("Unsupported image architecture.");
        for (const label of [
          "ai.softbox.protocol",
          "ai.softbox.runner-metadata",
          "ai.softbox.controller",
        ])
          if (details.Config?.Labels?.[label] !== "1")
            throw new Error(
              "Image does not support the installed update/rollback baseline.",
            );
      }
      await durableJson(
        join(root, "releases", `${release.version}.json`),
        release,
      );
    },
    drained: async () => (await health())?.drained === true,
    authorize: async (revision) => {
      const token = (await readFile(gatewayTokenPath, "utf8")).trim();
      const response = await request(
        `http://127.0.0.1:${trust.port}/__softbox/update/authorize`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: JSON.stringify({ revision }),
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!response.ok)
        throw new Error("Update authorization changed or unavailable.");
    },
    replace: async (image, config) => {
      imageId.parse(image);
      config = runnerConfigSchema.parse(config);
      if (config.root !== root || config.provider !== initial.provider)
        throw new Error("Update cannot change machine or storage identity.");
      const desired = JSON.parse(
        await runDocker(["image", "inspect", image]),
      )[0].Id;
      const current = await inspect();
      const saved = await readRunnerConfig(configPath);
      if (
        current?.State.Running &&
        current.Image === desired &&
        current.Config.Labels?.["ai.softbox.runner-version"] ===
          config.runnerVersion &&
        JSON.stringify(saved) === JSON.stringify(config)
      )
        return;
      if (current) {
        // Never force-kill work. An unresponsive stop leaves the recovery journal.
        if (current.State.Running)
          await runDocker(["stop", "--timeout", "-1", name], {
            timeout: 60_000,
          });
        await runDocker(["rm", name]);
      }
      await durableJson(configPath, config);
      await runDocker([
        "run",
        "-d",
        "--name",
        name,
        "--restart",
        "unless-stopped",
        "--label",
        `ai.softbox.runner-root=${root}`,
        "--label",
        `ai.softbox.runner-version=${config.runnerVersion}`,
        "--read-only",
        "--cap-drop",
        "ALL",
        "--cap-add",
        "CHOWN",
        "--cap-add",
        "DAC_OVERRIDE",
        "--security-opt",
        "no-new-privileges:true",
        "--pids-limit",
        "256",
        "--memory",
        "512m",
        "--cpus",
        "1",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,size=134217728",
        ...mount("/var/run/docker.sock", "/var/run/docker.sock"),
        ...mount(root, root),
        "--env",
        `SOFTBOX_RUNNER_CONFIG=${configPath}`,
        "--publish",
        `127.0.0.1:${trust.port}:4173`,
        image,
      ]);
    },
    healthy: async (version) => {
      const result = await health();
      return result?.ready === true && result.runnerVersion === version;
    },
    save: (journal) => durableJson(updatePath(root, "journal"), journal),
  };
  return { driver, root, publicKey: trust.publicKey };
}
