import {
  cp,
  mkdir,
  readFile,
  readdir,
  chown,
  chmod,
  rename,
  rm,
  mkdtemp,
} from "node:fs/promises";
import { join } from "node:path";
import { appPaths, checkedDirectory, type RunnerConfig } from "./config";
import { privateJson } from "../harnesses/store";
import { publishLocalCandidate } from "./build";
import { verifyArtifact } from "../appBackend/artifact";
import { liveManifestSchema } from "../shared/manifest";
import { starterCatalog } from "../shared/starters";
import type { BuildVersionResult } from "../build";

type Reservation = {
  key: string;
  revision: number;
  appId: string;
  state: "installing" | "installed" | "deleted";
};
export async function installStarters(options: {
  config: RunnerConfig;
  packageRoot?: string;
  reserve(): Promise<Reservation[]>;
  initialize(appId: string, digest: string): Promise<unknown>;
  seed(input: {
    appId: string;
    slug: string;
    name: string;
    manifestUrl: string;
    stateJson: string;
    buildLog: string;
    files: [];
    iconAssetPath?: string;
    backendDigest?: string;
  }): Promise<unknown>;
  own?: (path: string) => Promise<void>;
}) {
  const own = options.own ?? ownSource;
  for (const reservation of await options.reserve()) {
    if (reservation.state !== "installing") continue;
    const starter = starterCatalog.find((s) => s.key === reservation.key);
    if (!starter) throw new Error("Unknown starter");
    const paths = appPaths(options.config, reservation.appId);
    const template = join(
      options.packageRoot ?? "/opt/softbox/starters",
      starter.key,
      String(reservation.revision),
    );
    const checkpointParent = join(options.config.root, "metadata/starters");
    const checkpoint = join(checkpointParent, reservation.appId);
    await mkdir(checkpointParent, { recursive: true, mode: 0o700 });
    await checkedDirectory(checkpointParent);
    try {
      await checkedDirectory(checkpoint);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const temporary = await mkdtemp(join(checkpointParent, ".copy-"));
      try {
        await cp(template, temporary, { recursive: true });
        await rename(temporary, checkpoint);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }
    const marker = join(paths.workspaces, ".softbox-prepared.json");
    const parent = join(paths.workspaces, "..");
    await mkdir(parent, { recursive: true });
    await checkedDirectory(parent);
    try {
      const saved = JSON.parse(await readFile(marker, "utf8"));
      if (
        saved.appId !== reservation.appId ||
        saved.key !== starter.key ||
        saved.revision !== reservation.revision
      )
        throw new Error("Starter source identity mismatch");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // Publish a complete source tree atomically from the private checkpoint.
      // A subsequent release never overlays a newer template.
      const temporary = await mkdtemp(join(parent, ".starter-"));
      try {
        await cp(join(checkpoint, "source"), temporary, { recursive: true });
        const config = JSON.parse(
          await readFile(join(temporary, "softbox.config.json"), "utf8"),
        );
        await privateJson(join(temporary, "softbox.config.json"), {
          ...config,
          appId: reservation.appId,
        });
        await privateJson(join(temporary, ".softbox-prepared.json"), {
          ...reservation,
        });
        await own(temporary);
        await rename(temporary, paths.workspaces); // Existing source is never replaced.
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }
    await checkedDirectory(paths.workspaces);
    const saved = JSON.parse(
      await readFile(join(checkpoint, "build.json"), "utf8"),
    );
    const oldId = `starter-${starter.key}`;
    const replace = (text: string) =>
      text.replaceAll(`/apps/${oldId}/`, `/apps/${reservation.appId}/`);
    const manifest = liveManifestSchema.parse({
      ...JSON.parse(replace(JSON.stringify(saved.manifest))),
      appId: reservation.appId,
    });
    const result: BuildVersionResult = {
      manifest,
      stateJson: manifest.stateJson,
      buildLog: "Prepared starter; no AI request or on-machine build.",
      artifacts: saved.artifacts.map(
        (a: { key: string; body: string; contentType: string }) => ({
          ...a,
          key: a.key.replace(`apps/${oldId}/`, `apps/${reservation.appId}/`),
          body: a.key.endsWith("/manifest.json")
            ? Buffer.from(JSON.stringify(manifest))
            : Buffer.from(a.body, "base64"),
        }),
      ),
    };
    if (!manifest.backend) throw new Error("Starter backend missing");
    const pinnedBackend = join(checkpoint, "backend");
    const verified = await verifyArtifact(
      pinnedBackend,
      manifest.backend.digest,
    );
    const backendRoot = join(paths.artifacts, "backend");
    const backendParent = join(backendRoot, "artifacts");
    await mkdir(backendParent, { recursive: true });
    const temporaryBackend = await mkdtemp(join(backendParent, ".starter-"));
    try {
      await cp(verified.sourceRoot, temporaryBackend, { recursive: true });
      // The isolated backend runs as UID 1000. Release/checkpoint files belong
      // to the coordinator, so make only the immutable mounted artifact readable.
      await readableArtifact(temporaryBackend);
      await rename(
        temporaryBackend,
        join(backendParent, manifest.backend.digest),
      ).catch(async (error: NodeJS.ErrnoException) => {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code ?? "")) throw error;
        await verifyArtifact(backendRoot, manifest.backend!.digest);
      });
    } finally {
      await rm(temporaryBackend, { recursive: true, force: true });
    }
    await publishLocalCandidate(options.config, reservation.appId, result);
    await options.initialize(reservation.appId, manifest.backend.digest);
    await options.seed({
      appId: reservation.appId,
      slug: starter.key,
      name: starter.name,
      manifestUrl: `/artifacts/apps/${reservation.appId}/v1/manifest.json`,
      stateJson: manifest.stateJson,
      buildLog: result.buildLog,
      files: [],
      iconAssetPath: manifest.iconUrl,
      backendDigest: manifest.backend.digest,
    });
  }
}
async function ownSource(path: string): Promise<void> {
  await chown(path, 1000, 1000);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isSymbolicLink())
      throw new Error("Starter symlink is not supported");
    if (entry.isDirectory()) await ownSource(child);
    else await chown(child, 1000, 1000);
  }
}

async function readableArtifact(path: string): Promise<void> {
  await chmod(path, 0o755);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isSymbolicLink())
      throw new Error("Backend symlink is not supported");
    if (entry.isDirectory()) await readableArtifact(child);
    else await chmod(child, 0o444);
  }
}
