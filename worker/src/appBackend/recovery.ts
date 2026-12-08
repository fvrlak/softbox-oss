import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { artifactRoot, verifyArtifact } from "./artifact";
import { snapshotDatabase } from "./database";
import {
  assertSafePath,
  databasePath,
  ensureDataDirectory,
  type DatabaseBinding,
} from "./paths";
import { acquireRuntimeLock } from "../hosted/runtimeLock";

export class RecoveryError extends Error {}

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const inventorySchema = z.array(
  z.object({ table: z.string(), rows: z.string() }),
);
const archiveSchema = z.object({
  format: z.literal(1),
  workspaceId: z.string(),
  appId: z.string(),
  versionId: z.string(),
  digest: digestSchema,
  createdAt: z.string().datetime(),
  sha256: digestSchema,
  inventory: inventorySchema,
  database: z.string(),
  files: z.record(z.string(), z.string()),
});
const MAX_BYTES = 128 * 1024 * 1024;
const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
function keyBytes(key: string) {
  if (!/^[a-f0-9]{64}$/i.test(key))
    throw new RecoveryError(
      "Backup encryption key must be 32 bytes encoded as hex",
    );
  return Buffer.from(key, "hex");
}
function seal(bytes: Buffer, key: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), nonce);
  cipher.setAAD(Buffer.from("softbox-backup-v1"));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([
    Buffer.from("SBB1"),
    nonce,
    cipher.getAuthTag(),
    ciphertext,
  ]);
}
function unseal(bytes: Buffer, key: string) {
  if (bytes.length > MAX_BYTES || bytes.subarray(0, 4).toString() !== "SBB1")
    throw new RecoveryError("Invalid backup envelope or size");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    keyBytes(key),
    bytes.subarray(4, 16),
  );
  cipher.setAAD(Buffer.from("softbox-backup-v1"));
  cipher.setAuthTag(bytes.subarray(16, 32));
  return Buffer.concat([cipher.update(bytes.subarray(32)), cipher.final()]);
}
export function inspectDatabase(path: string) {
  assertSafePath(path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const check = db.prepare("PRAGMA integrity_check").all();
    if (
      check.length !== 1 ||
      check[0].integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").all().length
    )
      throw new RecoveryError("Restored database integrity check failed");
    return db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
      )
      .all()
      .map(({ name }) => {
        const statement = db.prepare(
          `SELECT COUNT(*) AS count FROM "${String(name).replaceAll('"', '""')}"`,
        );
        statement.setReadBigInts(true);
        return { table: String(name), rows: String(statement.get()!.count) };
      });
  } finally {
    db.close();
  }
}

// Shares the runtime's per-app lock. Online backup also captures WAL commits from
// independent SQLite connections. Pending promotions require reconciliation first.
export async function createRecoveryBackup(
  binding: DatabaseBinding,
  version: { id: string; digest: string },
  key: string,
) {
  keyBytes(key);
  if (binding.previewId)
    throw new RecoveryError("Disaster recovery backs up live storage only");
  const path = databasePath(binding);
  const root = dirname(dirname(path));
  const lock = await acquireRuntimeLock(
    `softbox-app-${hash(Buffer.from(root))}`,
  );
  let temporary: string | undefined;
  try {
    if (existsSync(join(root, "promotion.json")))
      throw new RecoveryError("Reconcile pending promotion before backup");
    const artifact = await verifyArtifact(binding.dataRoot, version.digest);
    assertSafePath(path);
    ensureDataDirectory(join(root, "backups"));
    temporary = await mkdtemp(join(root, "backups", ".upload-"));
    const snapshot = join(temporary, "app.sqlite");
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      await snapshotDatabase(db, snapshot);
    } finally {
      db.close();
    }
    const copy = new DatabaseSync(snapshot, { readOnly: true });
    try {
      const applied = copy
        .prepare("SELECT name,checksum FROM _softbox_migrations ORDER BY name")
        .all();
      const names = (await readdir(artifact.migrationsDirectory)).sort();
      const expected = await Promise.all(
        names.map(async (name) => ({
          name,
          checksum: hash(
            await readFile(join(artifact.migrationsDirectory, name)),
          ),
        })),
      );
      if (JSON.stringify(applied) !== JSON.stringify(expected))
        throw new RecoveryError(
          "Backup version does not match live migration ledger",
        );
    } finally {
      copy.close();
    }
    if ((await stat(snapshot)).size > MAX_BYTES * 0.7)
      throw new RecoveryError("Database exceeds backup archive capacity");
    const database = await readFile(snapshot);
    const files: Record<string, string> = {};
    for (const name of [
      "backend.mjs",
      "checksums.json",
      ...(await readdir(artifact.migrationsDirectory)).map(
        (n) => `migrations/${n}`,
      ),
    ])
      files[name] = await readFile(join(artifact.sourceRoot, name), "utf8");
    const manifest = {
      format: 1,
      workspaceId: binding.workspaceId,
      appId: binding.appId,
      versionId: version.id,
      digest: version.digest,
      createdAt: new Date().toISOString(),
      sha256: hash(database),
      inventory: inspectDatabase(snapshot),
      database: database.toString("base64"),
      files,
    };
    const bytes = Buffer.from(JSON.stringify(manifest));
    if (bytes.length + 32 > MAX_BYTES)
      throw new RecoveryError(
        "Backup exceeds the 128 MiB archive limit; live database is unchanged",
      );
    return seal(bytes, key);
  } finally {
    try {
      if (temporary) await rm(temporary, { recursive: true, force: true });
    } finally {
      await new Promise<void>((done) => lock.close(() => done()));
    }
  }
}

// A new root is mandatory. No live replacement, registry mutation or migration.
export async function restoreRecoveryBackup(
  bytes: Buffer,
  key: string,
  destinationRoot: string,
  expected: { workspaceId: string; appId: string },
) {
  const archive = archiveSchema.parse(
    JSON.parse(unseal(bytes, key).toString("utf8")),
  );
  if (
    archive.workspaceId !== expected.workspaceId ||
    archive.appId !== expected.appId
  )
    throw new RecoveryError("Backup workspace/app identity mismatch");
  const binding = {
    dataRoot: destinationRoot,
    workspaceId: expected.workspaceId,
    appId: expected.appId,
  };
  const destination = databasePath(binding);
  assertSafePath(destinationRoot, true);
  // Exclusive mkdir also rejects an existing empty root, including the live root.
  await mkdir(destinationRoot, { mode: 0o700 });
  try {
    const bytes = Buffer.from(archive.database, "base64");
    if (hash(bytes) !== archive.sha256)
      throw new RecoveryError("Backup database checksum mismatch");
    ensureDataDirectory(dirname(destination));
    await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
    const inventory = inspectDatabase(destination);
    if (JSON.stringify(inventory) !== JSON.stringify(archive.inventory))
      throw new RecoveryError("Backup record counts differ");
    const root = artifactRoot(destinationRoot, archive.digest);
    ensureDataDirectory(join(root, "migrations"));
    for (const [name, contents] of Object.entries(archive.files)) {
      if (
        !["backend.mjs", "checksums.json"].includes(name) &&
        !/^migrations\/\d{4}_[a-z0-9_-]+\.sql$/.test(name)
      )
        throw new RecoveryError("Invalid backup artifact path");
      await writeFile(join(root, name), contents, { flag: "wx", mode: 0o400 });
    }
    await verifyArtifact(destinationRoot, archive.digest);
    const report = {
      workspaceId: archive.workspaceId,
      appId: archive.appId,
      versionId: archive.versionId,
      digest: archive.digest,
      createdAt: archive.createdAt,
      sha256: archive.sha256,
      inventory,
    };
    await writeFile(
      join(destinationRoot, "restore-report.json"),
      JSON.stringify(report, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    return report;
  } catch (error) {
    await rm(destinationRoot, { recursive: true, force: true });
    throw error;
  }
}

export interface BackupStore {
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  list(prefix: string): Promise<{ key: string; modified: Date }[]>;
  delete(key: string): Promise<void>;
}
export function backupPrefix(binding: DatabaseBinding) {
  databasePath(binding);
  return `softbox-backups/v1/${binding.workspaceId}/${binding.appId}/`;
}
// Retention is scoped to this app and runs only after a full download/restore.
// A failed upload/verification never removes older recovery points.
export async function uploadRecoveryBackup(
  store: BackupStore,
  binding: DatabaseBinding,
  version: { id: string; digest: string },
  encryptionKey: string,
  retentionDays: number,
) {
  if (!Number.isInteger(retentionDays) || retentionDays < 1)
    throw new RecoveryError("Retention must be a positive number of days");
  const bytes = await createRecoveryBackup(binding, version, encryptionKey);
  const prefix = backupPrefix(binding);
  const objectKey = `${prefix}${Date.now()}-${randomUUID()}.sbbackup`;
  await store.put(objectKey, bytes);
  const downloaded = await store.get(objectKey);
  if (hash(downloaded) !== hash(bytes))
    throw new RecoveryError(
      "Uploaded backup verification failed; retention skipped",
    );
  const tempParent = join(binding.dataRoot, "restore-checks");
  ensureDataDirectory(tempParent);
  const restored = join(tempParent, randomUUID());
  try {
    await restoreRecoveryBackup(downloaded, encryptionKey, restored, binding);
  } finally {
    await rm(restored, { recursive: true, force: true });
  }
  const cutoff = Date.now() - retentionDays * 86400000;
  for (const object of await store.list(prefix)) {
    if (
      object.key.startsWith(prefix) &&
      /^\d+-[a-f0-9-]{36}\.sbbackup$/.test(object.key.slice(prefix.length)) &&
      object.key !== objectKey &&
      object.modified.getTime() < cutoff
    )
      await store.delete(object.key);
  }
  return { objectKey, verified: true };
}
