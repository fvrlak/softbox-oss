import { assertArtifacts } from "../shared/operationalLimits.js";
import { constants } from "node:fs";
import {
  mkdir,
  mkdtemp,
  chmod,
  chown,
  open,
  rm,
  writeFile,
  rename,
  link,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import type { BuildVersionResult } from "../build";
import { liveManifestSchema } from "../shared/manifest";
import { readRunnerConfig, appPaths } from "./config";
import { AppExecutor } from "./executor";
import { executionWorkspace } from "./capturedSource";

export async function executionForWorkspace(appRoot: string) {
  const config = await readRunnerConfig();
  const { appId } = await executionWorkspace(config, appRoot);
  return { config, appId, executor: new AppExecutor(config) };
}
export async function installInContainer(appRoot: string) {
  const { executor, appId } = await executionForWorkspace(appRoot);
  const raw = await executor.run(
    appId,
    ["node", "/opt/softbox/build.mjs", "install"],
    { network: "registry", workspace: appRoot },
  );
  const manager = z.enum(["pnpm", "npm", "yarn", "bun"]);
  return z
    .discriminatedUnion("installed", [
      z.object({
        installed: z.literal(true),
        packageManager: manager,
        relativeAppRoot: z.string(),
        reason: z.string(),
      }),
      z.object({
        installed: z.literal(false),
        packageManager: manager.nullable(),
        relativeAppRoot: z.string(),
        reason: z.string(),
      }),
    ])
    .parse(JSON.parse(raw));
}
export async function buildInContainer(
  appId: string,
  version: number,
  appRoot: string,
  publicUrl: string,
): Promise<BuildVersionResult> {
  const execution = await executionForWorkspace(appRoot);
  if (execution.appId !== appId)
    throw new Error("App identity does not match workspace");
  const temporaryRoot = join(execution.config.root, "metadata", "builds");
  await mkdir(temporaryRoot, { recursive: true, mode: 0o700 });
  const output = await mkdtemp(join(temporaryRoot, "candidate-"));
  await chmod(output, 0o700);
  await chown(output, 1000, 1000);
  try {
    await execution.executor.run(
      appId,
      [
        "node",
        "/opt/softbox/build.mjs",
        "build",
        appId,
        String(version),
        publicUrl,
      ],
      { output, workspace: appRoot },
    );
    const file = await open(
      join(output, "result.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let raw: string;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024)
        throw new Error("Invalid build output");
      raw = await file.readFile("utf8");
    } finally {
      await file.close();
    }
    const result = z
      .object({
        manifest: liveManifestSchema,
        stateJson: z.string(),
        buildLog: z.string(),
        artifacts: z
          .array(
            z.object({
              key: z.string(),
              body: z.string(),
              contentType: z.string(),
            }),
          )
          .max(4096),
        backendFiles: z.record(z.string(), z.string()).optional(),
      })
      .strict()
      .parse(JSON.parse(raw));
    if (result.manifest.appId !== appId || result.manifest.version !== version)
      throw new Error("Invalid candidate identity");
    for (const artifact of result.artifacts) {
      if (
        !new RegExp(
          `^apps/${appId}/(?:shared/[A-Za-z0-9_.-]+|v${version}/manifest\\.json)$`,
        ).test(artifact.key)
      )
        throw new Error("Artifact escaped app scope");
    }
    const urls = new Set(result.artifacts.map((a) => `${publicUrl}/${a.key}`));
    if (
      !urls.has(result.manifest.entryUrl) ||
      (result.manifest.iconUrl !== undefined &&
        !urls.has(result.manifest.iconUrl)) ||
      !result.manifest.assets ||
      result.manifest.assets.some((asset) => !urls.has(asset.url)) ||
      result.manifest.cssUrls.some((url) => !urls.has(url)) ||
      result.manifest.chunkBaseUrl !== `${publicUrl}/apps/${appId}/shared/` ||
      result.stateJson !== result.manifest.stateJson
    )
      throw new Error("Candidate manifest escaped artifact scope");
    const manifestArtifacts = result.artifacts.filter(
      (a) => a.key === `apps/${appId}/v${version}/manifest.json`,
    );
    if (
      manifestArtifacts.length !== 1 ||
      JSON.stringify(
        liveManifestSchema.parse(
          JSON.parse(
            Buffer.from(manifestArtifacts[0].body, "base64").toString("utf8"),
          ),
        ),
      ) !== JSON.stringify(result.manifest)
    )
      throw new Error("Candidate manifest bytes do not match metadata");
    // Backend bytes are data here. Verification does not import/evaluate app code.
    if (result.manifest.backend) {
      const digest = result.manifest.backend.digest;
      const dataRoot = join(
        execution.config.root,
        "artifacts",
        appId,
        "backend",
      );
      const parent = join(dataRoot, "artifacts");
      await mkdir(parent, { recursive: true });
      const staging = await mkdtemp(join(parent, ".candidate-"));
      await chmod(staging, 0o755);
      try {
        await mkdir(join(staging, "migrations"));
        for (const [name, content] of Object.entries(
          result.backendFiles ?? {},
        )) {
          if (
            !["backend.mjs", "checksums.json"].includes(name) &&
            !/^migrations\/\d{4}_[a-z0-9_-]+\.sql$/.test(name)
          )
            throw new Error("Invalid backend output path");
          await writeFile(join(staging, name), content, {
            flag: "wx",
            mode: 0o444,
          });
        }
        // Verify inside a temporary digest namespace before publishing.
        const checkRoot = await mkdtemp(join(parent, ".verify-"));
        try {
          await mkdir(join(checkRoot, "artifacts"));
          await rename(staging, join(checkRoot, "artifacts", digest));
          const { verifyArtifact } = await import("../appBackend/artifact");
          await verifyArtifact(checkRoot, digest);
          await rename(
            join(checkRoot, "artifacts", digest),
            join(parent, digest),
          ).catch(async (error: NodeJS.ErrnoException) => {
            if (!["EEXIST", "ENOTEMPTY"].includes(error.code ?? ""))
              throw error;
            await verifyArtifact(dataRoot, digest);
          });
        } finally {
          await rm(checkRoot, { recursive: true, force: true });
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
    return {
      ...result,
      artifacts: result.artifacts.map((a) => ({
        ...a,
        body: Buffer.from(a.body, "base64"),
      })),
    };
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

// Explicit publication only; startup/reinstallation never calls this. Version
// collisions fail rather than overwriting an already published app bundle.
export async function publishLocalCandidate(
  config: import("./config").RunnerConfig,
  appId: string,
  result: BuildVersionResult,
) {
  assertArtifacts(result.artifacts);
  const root = join(appPaths(config, appId).artifacts, "frontend");
  for (const artifact of result.artifacts) {
    if (!artifact.key.startsWith(`apps/${appId}/`))
      throw new Error("Invalid publication app");
    const relative = artifact.key.slice(`apps/${appId}/`.length);
    if (
      !new RegExp(
        `^(?:shared/[A-Za-z0-9_.-]+|v${result.manifest.version}/manifest\\.json)$`,
      ).test(relative)
    )
      throw new Error("Invalid publication path");
    const { dirname } = await import("node:path");
    const path = join(root, relative);
    await mkdir(dirname(path), { recursive: true });
    const { checkedDirectory } = await import("./config");
    await checkedDirectory(dirname(path));
    // Complete bytes become visible atomically; retries never see a truncated
    // immutable artifact after an interrupted publication.
    const temporary = join(dirname(path), `.publish-${randomUUID()}`);
    const staged = await open(temporary, "wx", 0o444);
    try {
      await staged.writeFile(artifact.body);
      await staged.sync();
    } finally {
      await staged.close();
    }
    try {
      await link(temporary, path).catch(
        async (error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
          const file = await open(
            path,
            constants.O_RDONLY | constants.O_NOFOLLOW,
          );
          try {
            if (!(await file.readFile()).equals(Buffer.from(artifact.body)))
              throw new Error("Published artifact is immutable");
          } finally {
            await file.close();
          }
        },
      );
      const directory = await open(dirname(path), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
