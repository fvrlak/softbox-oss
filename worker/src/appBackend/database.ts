import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, isAbsolute, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { MigrationPolicyError } from "./migrationPolicy";
import {
  assertSafePath,
  databasePath,
  ensureDataDirectory,
  type DatabaseBinding,
} from "./paths";

export class DatabaseError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function databaseError(error: unknown): DatabaseError {
  if (error instanceof DatabaseError) return error;
  const code = Number((error as { errcode?: number })?.errcode) & 255;
  const kind =
    (
      {
        5: "DATABASE_BUSY",
        6: "DATABASE_BUSY",
        11: "DATABASE_CORRUPT",
        26: "DATABASE_CORRUPT",
        13: "DATABASE_FULL",
        14: "DATABASE_UNAVAILABLE",
        10: "DATABASE_IO",
        8: "DATABASE_READ_ONLY",
      } as Record<number, string>
    )[code] ?? "DATABASE_ERROR";
  return new DatabaseError(kind, "Database operation failed", { cause: error });
}

export function assertBackendRuntime(): void {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major !== 24 || minor < 14)
    throw new Error("App backend contract 1 requires Node >=24.14.0 <25");
}

export function openDatabase(
  binding: DatabaseBinding,
  options: {
    initialize?: boolean;
    migrationsDirectory: string;
    validateOnly?: boolean;
  },
): DatabaseSync {
  assertBackendRuntime();
  const path = databasePath(binding);
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    assertSafePath(path + suffix);
  if (!existsSync(path) && !options.initialize)
    throw new DatabaseError(
      "DATABASE_MISSING",
      "Expected database is missing; explicit initialization is required",
    );
  if (options.initialize) ensureDataDirectory(dirname(path));
  let db: DatabaseSync | undefined;
  try {
    // Reserve a private file only during explicit creation. Normal opens never create.
    if (options.initialize) {
      try {
        closeSync(openSync(path, "wx", 0o600));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    db = new DatabaseSync(path, {
      timeout: 1000,
      enableForeignKeyConstraints: true,
      enableDoubleQuotedStringLiterals: false,
    });
    db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000;",
    );
    migrate(db, options.migrationsDirectory, options.validateOnly);
    return db;
  } catch (error) {
    db?.close();
    throw databaseError(error);
  }
}

export function migrate(
  db: DatabaseSync,
  directory: string,
  validateOnly = false,
  execute: (db: DatabaseSync, sql: string) => void = (connection, sql) => connection.exec(sql),
): void {
  const files = readdirSync(directory).sort();
  if (
    files.some((file) => !/^\d{4}_[a-z0-9_-]+\.sql$/.test(file)) ||
    new Set(files.map((f) => f.slice(0, 4))).size !== files.length
  ) {
    throw new DatabaseError(
      "MIGRATION_INVALID",
      "Migrations require unique ordered NNNN_name.sql filenames",
    );
  }
  const migrations = files.map((name) => {
    const sql = readFileSync(join(directory, name), "utf8");
    // The runner owns the transaction. SQL files are trusted app source, not user input.
    const tokens = sql.replace(
      /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"/g,
      " ",
    );
    if (
      /\b(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|PRAGMA)\b/i.test(
        tokens,
      )
    ) {
      throw new DatabaseError(
        "MIGRATION_INVALID",
        "Migration contains transaction or connection control SQL",
      );
    }
    return {
      name,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    };
  });
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS _softbox_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL) STRICT",
    );
    const applied = db
      .prepare("SELECT name, checksum FROM _softbox_migrations ORDER BY name")
      .all();
    for (
      let i = 0;
      i < (validateOnly ? migrations.length : applied.length);
      i++
    ) {
      if (
        applied[i]?.name !== migrations[i]?.name ||
        applied[i]?.checksum !== migrations[i]?.checksum
      ) {
        throw new DatabaseError(
          "MIGRATION_CHANGED",
          "Applied migrations were removed, reordered or edited",
        );
      }
    }
    for (const migration of validateOnly
      ? []
      : migrations.slice(applied.length)) {
      execute(db, migration.sql);
      db.prepare(
        "INSERT INTO _softbox_migrations (name, checksum) VALUES (?, ?)",
      ).run(migration.name, migration.checksum);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error instanceof DatabaseError || error instanceof MigrationPolicyError
      ? error
      : new DatabaseError(
          "MIGRATION_FAILED",
          "Migration failed; changes rolled back",
          { cause: error },
        );
  }
}

// SQLite's online backup API reads committed WAL content; never copy an open file.
// Destination is trusted configuration, must be new, and is removed on failure.
export async function snapshotDatabase(
  db: DatabaseSync,
  destination: string,
): Promise<void> {
  if (!isAbsolute(destination) || resolve(destination) !== destination) {
    throw new DatabaseError(
      "SNAPSHOT_INVALID_PATH",
      "Snapshot destination must be absolute and normalized",
    );
  }
  if (db.isTransaction) {
    throw new DatabaseError(
      "SNAPSHOT_BUSY",
      "Finish the source connection transaction before taking a snapshot",
    );
  }
  ensureDataDirectory(dirname(destination));
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    assertSafePath(destination + suffix);
    if (existsSync(destination + suffix))
      throw new DatabaseError(
        "SNAPSHOT_EXISTS",
        "Snapshot destination must be new",
      );
  }
  closeSync(openSync(destination, "wx", 0o600));
  try {
    await backup(db, destination);
    const copy = new DatabaseSync(destination, { readOnly: true });
    try {
      if (
        copy.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok"
      )
        throw new DatabaseError(
          "SNAPSHOT_INVALID",
          "Snapshot integrity check failed",
        );
    } finally {
      copy.close();
    }
  } catch (error) {
    unlinkSync(destination);
    throw databaseError(error);
  }
}
