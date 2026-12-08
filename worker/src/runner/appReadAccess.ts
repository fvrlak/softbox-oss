import {
  mkdir,
  mkdtemp,
  writeFile,
  chmod,
  rename,
  rm,
  lstat,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { normalizeAppSlug } from "../appIdentity";
import type { AppRecord } from "../convex";
import { assertSafePath, databasePath } from "../appBackend/paths";
import { snapshotDatabase } from "../appBackend/database";
import { appPaths, checkedDirectory, type RunnerConfig } from "./config";

export const APP_DATA_REFRESH_MS = 30_000;
export const APP_READ_INSTRUCTIONS = `The current Softbox app is writable at /workspace.
Your other apps on this machine are readable through /apps. Read /apps/index.json
and /apps/AGENTS.md to find apps by name, inspect their source, and query their
SQLite data directly with node:sqlite. You have the owner's read access to these
apps; do not assume that /workspace is their only app. Read other apps' AGENTS.md
before working with their code. Database snapshots are read-only, refreshed every
30 seconds, and timestamped in the index; report their age when freshness matters.
User-requested inspection of records is allowed. Keep records out of generated
source and build artifacts. Only the current app's source is writable.`;

type ReadableApp = Pick<AppRecord, "appId" | "slug" | "name">;
type Entry = ReadableApp & {
  sourcePath: string | null;
  databasePath: string | null;
  databaseStatus: "available" | "missing" | "unavailable";
  snapshotAt: string | null;
};
export type AppReadAccess = {
  root: string;
  sources: { source: string; target: string }[];
  refresh(): Promise<void>;
  close(): Promise<void>;
};

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

// The trusted coordinator obtains this catalog using its machine identity.
// Storage listings are not grants: old/deleted/unowned folders may remain there.
export async function createAppReadAccess(
  config: RunnerConfig,
  apps: ReadableApp[],
  currentAppId: string,
): Promise<AppReadAccess> {
  if (!apps.some((app) => app.appId === currentAppId))
    throw new Error("App read access denied");
  const parent = join(config.root, "metadata", "app-read-views");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await checkedDirectory(parent);
  const directory = await mkdtemp(join(parent, "session-"));
  const root = join(directory, "apps");
  const staging = join(directory, "staging");
  const sources: AppReadAccess["sources"] = [];
  const entries: Entry[] = [];
  const databases: {
    entry: Entry;
    path: string;
    destination: string;
    target: string;
  }[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let refreshing: Promise<void> | undefined;
  let closed = false;
  const used = new Set<string>();
  try {
    await mkdir(root, { mode: 0o755 });
    await chmod(root, 0o755);
    await mkdir(staging, { mode: 0o700 });
    for (const app of apps) {
      const paths = appPaths(config, app.appId);
      const base =
        normalizeAppSlug(app.slug || app.name).slice(0, 80) || app.appId;
      let alias = base;
      if (used.has(alias)) alias = `${base}-${app.appId}`;
      if (used.has(alias)) throw new Error("Duplicate app read path");
      used.add(alias);
      const target = `/apps/${alias}`;
      const appRoot = join(root, alias);
      await mkdir(join(appRoot, "data"), { recursive: true, mode: 0o755 });
      await chmod(appRoot, 0o755);
      await chmod(join(appRoot, "data"), 0o755);
      let sourcePath: string | null = null;
      if (await exists(paths.workspaces)) {
        sources.push({
          source: await checkedDirectory(paths.workspaces),
          target: `${target}/source`,
        });
        await mkdir(join(appRoot, "source"), { mode: 0o755 });
        sourcePath = `${target}/source`;
      }
      const entry: Entry = {
        appId: app.appId,
        name: app.name,
        slug: app.slug,
        sourcePath,
        databasePath: null,
        databaseStatus: "missing",
        snapshotAt: null,
      };
      entries.push(entry);
      databases.push({
        entry,
        path: databasePath({
          dataRoot: join(paths.volumes, "backend"),
          workspaceId: "machine",
          appId: app.appId,
        }),
        destination: join(appRoot, "data", "app.sqlite"),
        target: `${target}/data/app.sqlite`,
      });
    }
    await writeFile(
      join(root, "AGENTS.md"),
      `# Your Softbox apps\n\n${APP_READ_INSTRUCTIONS}\n\nRead index.json to match app names to source and database paths.\nOpen databases with new DatabaseSync(path, { readOnly: true }).\nSnapshots include committed SQLite WAL data and are replaced atomically.\nClose and reopen a SQLite connection to read a newer snapshot.\nIf a database is unavailable, report that rather than using an older snapshot.\nNewly created apps appear when a new native Codex session starts.\n`,
      { mode: 0o444 },
    );

    const refreshOnce = async () => {
      for (const { entry, path, destination, target } of databases) {
        if (closed) return;
        const temporary = join(staging, `${randomUUID()}.sqlite`);
        let db: DatabaseSync | undefined;
        try {
          if (!(await exists(path))) {
            entry.databaseStatus = "missing";
            await rm(destination, { force: true });
            entry.databasePath = null;
            entry.snapshotAt = null;
            continue;
          }
          for (const suffix of ["", "-wal", "-shm", "-journal"])
            assertSafePath(path + suffix);
          db = new DatabaseSync(path, { readOnly: true, timeout: 1000 });
          await snapshotDatabase(db, temporary);
          // Online backup preserves WAL mode. A read-only bind mount cannot
          // create WAL/SHM sidecars, so publish a self-contained snapshot.
          const snapshot = new DatabaseSync(temporary);
          try {
            snapshot.exec("PRAGMA journal_mode=DELETE");
          } finally {
            snapshot.close();
          }
          await chmod(temporary, 0o444);
          await rename(temporary, destination);
          entry.databasePath = target;
          entry.databaseStatus = "available";
          entry.snapshotAt = new Date().toISOString();
        } catch {
          // Never log rows, database error payloads, or credentials.
          await rm(destination, { force: true });
          entry.databasePath = null;
          entry.databaseStatus = "unavailable";
          entry.snapshotAt = null;
        } finally {
          db?.close();
          for (const suffix of ["", "-wal", "-shm", "-journal"])
            await rm(temporary + suffix, { force: true });
        }
      }
      const temporaryIndex = join(staging, "index.json");
      await writeFile(
        temporaryIndex,
        JSON.stringify(
          {
            currentAppId,
            refreshedAt: new Date().toISOString(),
            refreshIntervalMs: APP_DATA_REFRESH_MS,
            apps: entries,
          },
          null,
          2,
        ) + "\n",
        { mode: 0o444 },
      );
      await rename(temporaryIndex, join(root, "index.json"));
    };
    const refresh = () => {
      if (closed) return Promise.resolve();
      if (!refreshing)
        refreshing = refreshOnce().finally(() => {
          refreshing = undefined;
        });
      return refreshing;
    };
    await refresh();
    timer = setInterval(() => {
      void refresh().catch(() => {});
    }, APP_DATA_REFRESH_MS);
    timer.unref();
    return {
      root,
      sources,
      refresh,
      close: async () => {
        closed = true;
        clearInterval(timer);
        await refreshing?.catch(() => {});
        await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    clearInterval(timer);
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
