import { assertAdditiveSql } from "./migrationPolicy";
import { executeAutomaticMigration } from "./automaticMigration";
export { MigrationPolicyError } from "./migrationPolicy";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { acquireRuntimeLock } from "../hosted/runtimeLock";
import { verifyArtifact } from "./artifact";
import { migrate, openDatabase, snapshotDatabase } from "./database";
import {
  databasePath,
  ensureDataDirectory,
  type DatabaseBinding,
} from "./paths";
import { startBackend } from "./runner";

export type BackendVersion = { id: string; digest: string };
export type BackendSelection = {
  active: BackendVersion;
  selected: BackendVersion;
};
export type BackendRegistry = {
  resolve(appId: string, versionId: string): Promise<BackendSelection>;
  activate(
    appId: string,
    versionId: string,
    expectedActiveId: string,
    mode: "automatic" | "manual",
  ): Promise<void>;
};
type Journal = {
  mode: "automatic" | "manual";
  from: BackendVersion;
  to: BackendVersion;
  backup: string;
};
type Running = Awaited<ReturnType<typeof startBackend>> & { touched: number };

function fingerprint(db: DatabaseSync): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        db
          .prepare(
            "SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name",
          )
          .all(),
        db
          .prepare(
            "SELECT name,checksum FROM _softbox_migrations ORDER BY name",
          )
          .all(),
      ]),
    )
    .digest("hex");
}
// Classify additions, then let SQLite validate full definitions on snapshots.
export function assertAdditiveMigrations(db: DatabaseSync, directory: string) {
  const applied = new Set(db.prepare("SELECT name FROM _softbox_migrations").all().map(r => r.name));
  for (const name of readdirSync(directory).sort()) {
    if (!applied.has(name)) assertAdditiveSql(readFileSync(join(directory, name), "utf8"));
  }
}
async function durableJson(path: string, value: unknown) {
  ensureDataDirectory(dirname(path));
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, path);
  const directory = await open(dirname(path), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export class BackendLifecycle {
  private running = new Map<string, Running>();
  private operations = new Set<Promise<unknown>>();
  private appQueues = new Map<string, Promise<unknown>>();
  private reaping = false;
  private timer: ReturnType<typeof setInterval>;
  private closed = false;
  constructor(
    private readonly options: {
      dataRoot: string;
      workspaceId: string;
      registry: BackendRegistry;
      idleMs?: number;
      artifactRoot?: string;
      launch?: typeof startBackend;
    },
  ) {
    this.timer = setInterval(
      () => {
        void this.reap();
      },
      Math.min(options.idleMs ?? 60000, 60000),
    );
    this.timer.unref();
  }
  private binding(appId: string, previewId?: string): DatabaseBinding {
    const binding = {
      dataRoot: this.options.dataRoot,
      workspaceId: this.options.workspaceId,
      appId,
      previewId,
    };
    databasePath(binding);
    return binding;
  }
  private appRoot(appId: string) {
    return dirname(dirname(databasePath(this.binding(appId))));
  }
  private async locked<T>(appId: string, fn: () => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("Backend runtime is stopping");
    // Calls owned by this runtime wait their turn, including idle cleanup.
    // The kernel lock still rejects a competing runtime/process.
    const previous = this.appQueues.get(appId) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      const key = createHash("sha256")
        .update(this.appRoot(appId))
        .digest("hex");
      const lock = await acquireRuntimeLock(`softbox-app-${key}`);
      try {
        return await fn();
      } finally {
        await new Promise<void>((done) => lock.close(() => done()));
      }
    });
    this.appQueues.set(appId, operation);
    this.operations.add(operation);
    try {
      return await operation;
    } finally {
      this.operations.delete(operation);
      if (this.appQueues.get(appId) === operation) this.appQueues.delete(appId);
    }
  }
  private async stop(key: string) {
    const process = this.running.get(key);
    if (process) {
      this.running.delete(key);
      await process.close();
    }
  }
  private async launch(
    appId: string,
    version: BackendVersion,
    preview: boolean,
  ) {
    const key = `${appId}:${preview ? version.id : "live"}`;
    let process = this.running.get(key);
    if (!process) {
      const artifact = await verifyArtifact(
        this.options.artifactRoot ?? this.options.dataRoot,
        version.digest,
      );
      process = {
        ...(await (this.options.launch ?? startBackend)({
          ...artifact,
          binding: this.binding(appId, preview ? version.id : undefined),
          validateOnly: true,
        })),
        touched: Date.now(),
      };
      this.running.set(key, process);
      const current = process;
      void process.exited.then(() => {
        if (this.running.get(key) === current) this.running.delete(key);
      });
      try {
        const health = await (process.request ?? fetch)(`${process.url}/api/health`, {
          headers: { Authorization: `Bearer ${process.token}` },
          signal: AbortSignal.timeout(5000),
        });
        if (
          !health.ok ||
          ((await health.json()) as { connected?: boolean }).connected !== true
        )
          throw new Error("Backend database health check failed");
      } catch (error) {
        await this.stop(key);
        throw error;
      }
    }
    process.touched = Date.now();
    return process;
  }
  // Used only for explicit initial creation, before central registration.
  async initialize(appId: string, digest: string) {
    return this.locked(appId, async () => {
      const artifact = await verifyArtifact(this.options.artifactRoot ?? this.options.dataRoot, digest);
      const db = openDatabase(this.binding(appId), {
        ...artifact,
        initialize: true,
      });
      db.close();
      await this.launch(appId, { id: "initial", digest }, false);
      await this.stop(`${appId}:live`);
    });
  }
  private async prepare(appId: string, selection: BackendSelection) {
    const { active, selected } = selection;
    const binding = this.binding(appId, selected.id);
    const metadata = join(dirname(databasePath(binding)), "preview.json");
    const artifact = await verifyArtifact(
      this.options.artifactRoot ?? this.options.dataRoot,
      selected.digest,
    );
    if (!existsSync(metadata)) {
      // An interrupted snapshot is never mistaken for a validated preview.
      if (existsSync(databasePath(binding))) {
        await this.stop(`${appId}:${selected.id}`);
        for (const suffix of ["", "-wal", "-shm"])
          await unlink(databasePath(binding) + suffix).catch(
            (e: NodeJS.ErrnoException) => {
              if (e.code !== "ENOENT") throw e;
            },
          );
      }
      const liveArtifact = await verifyArtifact(
        this.options.artifactRoot ?? this.options.dataRoot,
        active.digest,
      );
      const db = openDatabase(this.binding(appId), {
        ...liveArtifact,
        validateOnly: true,
      });
      try {
        const schema = fingerprint(db);
        await snapshotDatabase(db, databasePath(binding));
        const copy = openDatabase(binding, artifact);
        copy.close();
        await durableJson(metadata, {
          schema,
          from: active.id,
          digest: selected.digest,
          createdAt: Date.now(),
        });
      } finally {
        db.close();
      }
    }
    const metadataValue = JSON.parse(await readFile(metadata, "utf8"));
    if (metadataValue.digest !== selected.digest)
      throw new Error("Preview artifact mismatch");
    await this.launch(appId, selected, true);
    return metadataValue as { schema: string; from: string };
  }
  private journalPath(appId: string) {
    return join(this.appRoot(appId), "promotion.json");
  }
  private async recover(appId: string) {
    const path = this.journalPath(appId);
    if (!existsSync(path)) return;
    try {
      const journal: Journal = JSON.parse(await readFile(path, "utf8"));
      const selection = await this.options.registry.resolve(
        appId,
        journal.to.id,
      );
      if (selection.selected.digest !== journal.to.digest)
        throw new Error("Promotion artifact changed in registry");
      if (![journal.from.id, journal.to.id].includes(selection.active.id))
        throw new Error(
          "Promotion needs recovery: central active version changed",
        );
      await this.stop(`${appId}:live`);
      const artifact = await verifyArtifact(
        this.options.artifactRoot ?? this.options.dataRoot,
        journal.to.digest,
      );
      // Transactional migrations either committed fully or rolled back. Re-running
      // validates their checksums and applies only missing migrations.
      const oldArtifact = await verifyArtifact(
        this.options.artifactRoot ?? this.options.dataRoot,
        journal.from.digest,
      );
      const db = openDatabase(this.binding(appId), {
        ...oldArtifact,
        validateOnly: true,
      });
      try {
        assertAdditiveMigrations(db, artifact.migrationsDirectory);
        migrate(db, artifact.migrationsDirectory, false, executeAutomaticMigration);
      } finally {
        db.close();
      }
      await this.launch(appId, journal.to, false);
      if (selection.active.id !== journal.to.id)
        await this.options.registry.activate(
          appId,
          journal.to.id,
          journal.from.id,
          journal.mode,
        );
      // Verify even after a lost response. Until this succeeds, live requests fail
      // explicitly instead of accidentally running mismatched frontend/backend code.
      const confirmed = await this.options.registry.resolve(
        appId,
        journal.to.id,
      );
      if (confirmed.active.id !== journal.to.id)
        throw new Error("Promotion needs reconciliation");
      await unlink(path);
    } catch (error) {
      throw new Error(
        `Promotion recovery pending; live requests are paused. Retry after resolving the failure. Journal and backup are retained: ${error instanceof Error ? error.message : "backend unavailable"}`,
      );
    }
  }
  async promote(
    appId: string,
    versionId: string,
    mode: "automatic" | "manual" = "automatic",
  ) {
    return this.locked(appId, async () => {
      await this.recover(appId);
      const selection = await this.options.registry.resolve(appId, versionId);
      if (selection.active.id === versionId) {
        await this.launch(appId, selection.active, false);
        return;
      }
      const preview = await this.prepare(appId, selection);
      await this.stop(`${appId}:live`); // drain before snapshot/migration
      const oldArtifact = await verifyArtifact(
        this.options.artifactRoot ?? this.options.dataRoot,
        selection.active.digest,
      );
      const artifact = await verifyArtifact(
        this.options.artifactRoot ?? this.options.dataRoot,
        selection.selected.digest,
      );
      const db = openDatabase(this.binding(appId), {
        ...oldArtifact,
        validateOnly: true,
      });
      try {
        if (
          preview.from !== selection.active.id ||
          preview.schema !== fingerprint(db)
        )
          throw new Error(
            "Live schema/version changed since preview; preview must be revalidated",
          );
        assertAdditiveMigrations(db, artifact.migrationsDirectory);
        // Validate the complete ledger, including rollback compatibility, without
        // touching live: migration was already run against the preview snapshot.
        const backup = join(
          this.appRoot(appId),
          "backups",
          `${randomUUID()}.sqlite`,
        );
        await snapshotDatabase(db, backup);
        const validation = `${backup}.validation`;
        try {
          await snapshotDatabase(db, validation);
          const check = new DatabaseSync(validation, {enableForeignKeyConstraints: true});
          try { migrate(check, artifact.migrationsDirectory, false, executeAutomaticMigration); } finally { check.close(); }
        } finally {
          for (const suffix of ["", "-wal", "-shm", "-journal"])
            await unlink(validation + suffix).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== "ENOENT") throw error;
            });
        }
        await durableJson(this.journalPath(appId), {
          from: selection.active,
          to: selection.selected,
          backup,
          mode,
        } satisfies Journal);
      } finally {
        db.close();
      }
      await this.recover(appId);
    });
  }
  async request(
    appId: string,
    versionId: string,
    mode: "live" | "preview",
    method: string,
    path: string,
    body?: string,
  ) {
    if (
      !["GET", "POST"].includes(method) ||
      !/^\/api\/[a-z0-9/-]+$/.test(path) ||
      Buffer.byteLength(body ?? "") > 12000
    )
      throw new Error("Invalid app request");
    return this.locked(appId, async () => {
      await this.recover(appId);
      const selection = await this.options.registry.resolve(appId, versionId);
      if (mode === "live" && selection.active.id !== versionId)
        throw new Error("App version is no longer active; reload the app");
      if (mode === "preview") await this.prepare(appId, selection);
      const process = await this.launch(
        appId,
        selection.selected,
        mode === "preview",
      );
      try {
        const response = await (process.request ?? fetch)(process.url + path, {
          method,
          body,
          headers: {
            Authorization: `Bearer ${process.token}`,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(10000),
        });
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = response.body?.getReader();
        if (reader)
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 1_000_000) {
              await reader.cancel();
              throw new Error("App response exceeds limit");
            }
            chunks.push(value);
          }
        return {
          status: response.status,
          body: Buffer.concat(chunks).toString("utf8"),
        };
      } catch (error) {
        await this.stop(`${appId}:${mode === "preview" ? versionId : "live"}`);
        throw error;
      }
    });
  }
  private async reap() {
    if (this.closed || this.reaping) return;
    this.reaping = true;
    try {
      for (const [key, process] of this.running) {
        if (Date.now() - process.touched > (this.options.idleMs ?? 300000)) {
          const appId = key.split(":")[0];
          await this.locked(appId, async () => {
            // A request queued before cleanup may have used or replaced it.
            if (this.running.get(key) === process &&
                Date.now() - process.touched > (this.options.idleMs ?? 300000))
              await this.stop(key);
          }).catch(() => {});
        }
      }
    } finally {
      this.reaping = false;
    }
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await Promise.allSettled([...this.operations]);
    await Promise.all([...this.running.keys()].map((key) => this.stop(key)));
  }
}
