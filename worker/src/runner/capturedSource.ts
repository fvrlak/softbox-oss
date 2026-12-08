import { constants } from "node:fs";
import { mkdir, readdir, open, chown, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { join, basename, dirname, resolve } from "node:path";
import { appPaths, checkedDirectory, safeId, type RunnerConfig } from "./config";
import { nativeSourceSchema, type NativeSource } from "../shared/codexTerminal";
import { readPrivate } from "../harnesses/store";

// Package caches are installed dependencies, not source. A pnpm install may
// create this beside node_modules; hashing it can prevent even opening Codex.
const excluded = new Set(["node_modules", ".pnpm-store", ".git", "dist", ".softbox"]);
// Walk only regular files; never follow app-controlled links into another mount.
async function walk(root: string, copyTo?: string, legacyPnpmStore = false) {
  const hash = createHash("sha256");
  let bytes = 0, files = 0, entriesSeen = 0;
  async function visit(relative: string) {
    if (relative.split("/").length > 64) throw new Error("App source tree is too deep");
    const path = join(root, relative);
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (excluded.has(entry.name) && !(legacyPnpmStore && entry.name === ".pnpm-store")) continue;
      if (++entriesSeen > 20000) throw new Error("App source tree is too large");
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        hash.update(JSON.stringify([name, "directory"]));
        await checkedDirectory(join(root, name));
        if (copyTo) { await mkdir(join(copyTo, name)); await chown(join(copyTo, name), 1000, 1000); }
        await visit(name);
      } else {
        const file = await open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.nlink !== 1 || ++files > 10000 || (bytes += stat.size) > 128 * 1024 * 1024)
            throw new Error("App source exceeds capture limits or contains an unsupported file");
          const data = await file.readFile();
          hash.update(JSON.stringify([name, stat.mode & 0o777, data.length])).update(data);
          if (copyTo) {
            const target = await open(join(copyTo, name), "wx", stat.mode & 0o777);
            try { await target.writeFile(data); await target.chmod(stat.mode & 0o777); await target.chown(1000, 1000); } finally { await target.close(); }
          }
        } finally { await file.close(); }
      }
    }
  }
  await checkedDirectory(root);
  await visit("");
  return hash.digest("hex");
}
export const sourceDigest = (root: string) => walk(root);
export function captureRoot(config: RunnerConfig, appId: string, captureId: string) {
  safeId.parse(appId);
  nativeSourceSchema.shape.captureId.parse(captureId);
  return join(config.root, "metadata", "captures", appId, captureId, "workspace");
}
export async function captureSource(config: RunnerConfig, appId: string) {
  const captureId = randomUUID();
  const root = captureRoot(config, appId, captureId);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chown(root, 1000, 1000);
  try {
    const digest = await walk(appPaths(config, appId).workspaces, root);
    return { root, captureId, digest };
  } catch (error) { await rm(dirname(root), { recursive: true, force: true }); throw error; }
}
export async function capturedWorkspace(config: RunnerConfig, appId: string, source: NativeSource) {
  const expected = nativeSourceSchema.parse(source);
  const root = captureRoot(config, appId, source.captureId);
  const saved = nativeSourceSchema.parse(JSON.parse(await readPrivate(join(dirname(root), "source.json"))));
  // Convex can reorder object keys when returning a job. Identity is the field
  // values, not their JSON serialization order.
  if (!isDeepStrictEqual(saved, expected))
    throw new Error("Captured source identity or contents changed");
  // Format-1 captures from older runners may include the cache. Verify their
  // original digest before building a fresh copy with the cache excluded.
  if (await sourceDigest(root) !== expected.digest && await walk(root, undefined, true) !== expected.digest)
    throw new Error("Captured source identity or contents changed");
  return root;
}
function buildSourceRoot(config: RunnerConfig, appId: string, id: string) {
  safeId.parse(appId); nativeSourceSchema.shape.captureId.parse(id);
  return join(config.root, "metadata", "build-sources", appId, id, "workspace");
}
export async function prepareCapturedBuild(config: RunnerConfig, appId: string, source: NativeSource) {
  const captured = await capturedWorkspace(config, appId, source);
  const root = buildSourceRoot(config, appId, randomUUID());
  await mkdir(root, { recursive: true, mode: 0o700 }); await chown(root, 1000, 1000);
  try { await walk(captured, root); return root; }
  catch (error) { await rm(dirname(root), { recursive: true, force: true }); throw error; }
}
// Container launchers admit only canonical live workspaces or coordinator-owned captures.
export async function executionWorkspace(config: RunnerConfig, root: string) {
  const appId = basename(root);
  if (resolve(root) === appPaths(config, appId).workspaces) return { appId, root: await checkedDirectory(root) };
  const captureId = basename(dirname(root)), capturedApp = basename(dirname(dirname(root)));
  if (basename(root) !== "workspace" || root !== buildSourceRoot(config, capturedApp, captureId)) throw new Error("Invalid app workspace");
  await checkedDirectory(root);
  return { appId: capturedApp, root };
}
