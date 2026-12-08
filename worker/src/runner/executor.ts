import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  writeFile,
  rm,
  chmod,
  chown,
  readFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  appPaths,
  checkedDirectory,
  type RunnerConfig,
  safeId,
  imageId,
} from "./config";
import { docker, isolationFlags, mount } from "./docker";
import { executionWorkspace } from "./capturedSource";

export class AppExecutor {
  constructor(readonly config: RunnerConfig) {}
  async run(
    appId: string,
    command: string[],
    options: { network?: "registry"; output?: string; timeout?: number; workspace?: string } = {},
  ) {
    safeId.parse(appId);
    if (
      !command.length ||
      command.some((s) => typeof s !== "string" || s.includes("\0"))
    )
      throw new Error("Invalid command");
    const paths = appPaths(this.config, appId);
    const workspace = options.workspace ? await executionWorkspace(this.config, options.workspace) : { appId, root: await checkedDirectory(paths.workspaces) };
    if (workspace.appId !== appId) throw new Error("Build workspace escaped app scope");
    const name = `softbox-job-${randomBytes(12).toString("hex")}`;
    const network = `${name}-network`;
    const proxy = `${name}-proxy`;
    let proxyDir: string | undefined;
    let networkCreated = false;
    try {
      const env: string[] = [];
      if (options.network) {
        await docker([
          "network",
          "create",
          "--internal",
          "--opt",
          "com.docker.network.bridge.gateway_mode_ipv4=isolated",
          network,
        ]);
        networkCreated = true;
        const privateRoot = join(this.config.root, "metadata", "egress");
        await mkdir(privateRoot, { recursive: true, mode: 0o700 });
        proxyDir = await mkdtemp(join(privateRoot, "job-"));
        await chmod(proxyDir, 0o755);
        const token = randomBytes(32).toString("hex");
        await writeFile(
          join(proxyDir, "config.json"),
          JSON.stringify({ token, hosts: this.config.registryHosts }),
          { mode: 0o444 },
        );
        await docker([
          "create",
          "--name",
          proxy,
          "--label", `ai.softbox.transient-root=${this.config.root}`,
          ...isolationFlags,
          ...mount(proxyDir, "/proxy", true),
          this.config.toolchainImage,
          "node",
          "/opt/softbox/egress.mjs",
        ]);
        await docker(["network", "connect", network, proxy]);
        await docker(["start", proxy]);
        const proxyAddress = JSON.parse(await docker(["inspect", proxy]))[0]
          .NetworkSettings.Networks[network].IPAddress;
        const url = `http://job:${token}@${proxyAddress}:3128`;
        for (const key of [
          "HTTP_PROXY",
          "HTTPS_PROXY",
          "http_proxy",
          "https_proxy",
          "npm_config_https_proxy",
          "npm_config_proxy",
        ])
          env.push("--env", `${key}=${url}`);
      }
      const outputMount = options.output
        ? mount(await checkedDirectory(options.output), "/output")
        : [];
      return await docker(
        [
          "run",
          "--name",
          name,
          "--network",
          networkCreated ? network : "none",
          "--dns",
          "127.0.0.1",
          "--label", `ai.softbox.transient-root=${this.config.root}`,
          ...isolationFlags,
          ...mount(workspace.root, "/workspace"),
          ...outputMount,
          ...env,
          "--workdir",
          "/workspace",
          this.config.toolchainImage,
          ...command,
        ],
        { timeout: options.timeout ?? 600_000, limit: 1_000_000 },
      );
    } finally {
      // Timed-out CLI clients don't stop containers. Always remove the actual job.
      await docker(["rm", "-f", name]).catch(() => {});
      if (proxyDir) await docker(["rm", "-f", proxy]).catch(() => {});
      if (networkCreated)
        await docker(["network", "rm", network]).catch(() => {});
      if (proxyDir) await rm(proxyDir, { recursive: true, force: true });
    }
  }
  // Explicit creation only. The installer never calls this or touches existing apps.
  async createWorkspace(appId: string) {
    const paths = appPaths(this.config, appId);
    await mkdir(paths.workspaces, { mode: 0o755 });
    await chown(paths.workspaces, 1000, 1000);
    return paths;
  }
  // Owner/operator service grants live outside app source. No Compose, host paths,
  // privileged flags, ports or environment inheritance supplied by app code.
  async provisionService(appId: string, serviceId: string) {
    safeId.parse(appId);
    safeId.parse(serviceId);
    const { z } = await import("zod");
    const grant = z
      .object({
        image: imageId,
        command: z.array(z.string()).min(1),
        artifact: safeId.optional(),
      })
      .strict()
      .parse(
        JSON.parse(
          await readFile(
            join(
              this.config.root,
              "config",
              "services",
              `${appId}.${serviceId}.json`,
            ),
            "utf8",
          ),
        ),
      );
    const paths = appPaths(this.config, appId);
    const volume = join(paths.volumes, serviceId);
    const namespace = createHash("sha256")
      .update(this.config.root)
      .digest("hex")
      .slice(0, 12);
    const network = `softbox-app-${namespace}-${appId}`;
    const name = `softbox-service-${namespace}-${appId}-${serviceId}`;
    // Repeated provisioning never replaces or restarts a service.
    try {
      const existing = JSON.parse(await docker(["inspect", name]))[0];
      if (
        existing.Config.Labels?.["ai.softbox.service-root"] !== this.config.root
      )
        throw new Error("Service belongs to another installation");
      return name;
    } catch {
      /* New service. */
    }
    await mkdir(volume, { recursive: true, mode: 0o755 });
    await checkedDirectory(volume);
    await chown(volume, 1000, 1000);
    try {
      await docker(["network", "inspect", network]);
    } catch {
      await docker([
        "network",
        "create",
        "--internal",
        "--opt",
        "com.docker.network.bridge.gateway_mode_ipv4=isolated",
        network,
      ]);
    }
    const artifacts = grant.artifact
      ? mount(
          await checkedDirectory(join(paths.artifacts, grant.artifact)),
          "/app",
          true,
        )
      : [];
    await docker([
      "run",
      "-d",
      "--name",
      name,
      "--restart",
      "unless-stopped",
      "--label",
      `ai.softbox.service-root=${this.config.root}`,
      "--network",
      network,
      "--dns",
      "127.0.0.1",
      ...isolationFlags,
      ...mount(volume, "/data"),
      ...artifacts,
      "--workdir",
      grant.artifact ? "/app" : "/data",
      grant.image,
      ...grant.command,
    ]);
    return name;
  }
}
