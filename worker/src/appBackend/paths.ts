import { lstatSync, mkdirSync } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { isValidOpaqueAppId } from "../appIdentity";

export interface DatabaseBinding {
  dataRoot: string;
  workspaceId: string;
  appId: string;
  previewId?: string;
}

// Trusted runtime configuration only. No HTTP input is accepted here.
export function databasePath(binding: DatabaseBinding): string {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(binding.workspaceId) ||
    !isValidOpaqueAppId(binding.appId) ||
    binding.appId.length > 128
  ) {
    throw new Error("Invalid stable workspace or app ID");
  }
  if (
    !isAbsolute(binding.dataRoot) ||
    resolve(binding.dataRoot) !== binding.dataRoot ||
    binding.dataRoot === parse(binding.dataRoot).root
  ) {
    throw new Error(
      "Data root must be an absolute, normalized, dedicated directory",
    );
  }
  if (binding.previewId && !/^[a-zA-Z0-9_-]{1,128}$/.test(binding.previewId))
    throw new Error("Invalid preview ID");
  return join(
    binding.dataRoot,
    "workspaces",
    binding.workspaceId,
    "apps",
    binding.appId,
    ...(binding.previewId ? ["previews", binding.previewId] : ["live"]),
    "app.sqlite",
  );
}

export function assertSeparateDataRoot(
  dataRoot: string,
  sourceAndReleaseRoots: string[],
): void {
  for (const root of sourceAndReleaseRoots) {
    const rel = relative(resolve(root), resolve(dataRoot));
    if (
      !rel ||
      (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
    ) {
      throw new Error(
        "Data root must be outside app source and release directories",
      );
    }
  }
}

// Reject symlinks at every existing component, including SQLite sidecars.
// This prevents accidental aliases; it is not a hostile same-owner filesystem sandbox.
export function assertSafePath(path: string, directory = false): void {
  const absolute = resolve(path);
  let current = parse(absolute).root;
  const parts = absolute.slice(current.length).split(sep);
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (
      stat.isSymbolicLink() ||
      (i < parts.length - 1 || directory
        ? !stat.isDirectory()
        : !stat.isFile() || stat.nlink !== 1)
    ) {
      throw new Error("Unsafe database path");
    }
  }
}

export function ensureDataDirectory(path: string): void {
  assertSafePath(path, true);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  assertSafePath(path, true);
}
