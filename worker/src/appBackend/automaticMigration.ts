import { constants, type DatabaseSync } from "node:sqlite";
import {
  assertAdditiveSql,
  hasReplacementConflict,
  MigrationPolicyError,
} from "./migrationPolicy";

// Applied inside migrate()'s transaction, both on the validation copy and live.
// The lexer rejects explicit rewrites; SQLite also checks indirect writes.
export function executeAutomaticMigration(db: DatabaseSync, sql: string) {
  if (!db.isTransaction)
    throw new Error("Automatic migrations require a transaction");
  assertAdditiveSql(sql);
  const unsafe = new Set<string>();
  for (const table of db.prepare("PRAGMA table_list").all()) {
    if (table.schema !== "main" || table.type !== "table")
      unsafe.add(String(table.name).toLowerCase());
  }
  for (const table of db
    .prepare("SELECT name,sql FROM sqlite_master WHERE type='table'")
    .all()) {
    if (hasReplacementConflict(String(table.sql ?? "")))
      unsafe.add(String(table.name).toLowerCase());
  }
  let denied = false;
  db.setAuthorizer((action, table, name, database, trigger) => {
    const write = [
      constants.SQLITE_INSERT,
      constants.SQLITE_UPDATE,
      constants.SQLITE_DELETE,
    ].includes(action);
    const target = (table ?? "").toLowerCase();
    const forbidden =
      write &&
      (database !== "main" ||
        trigger !== null ||
        target.startsWith("_softbox_") ||
        (!target.startsWith("sqlite_") &&
          (action !== constants.SQLITE_INSERT || unsafe.has(target))));
    if (
      forbidden ||
      (action === constants.SQLITE_FUNCTION &&
        name?.toLowerCase() === "load_extension")
    ) {
      denied = true;
      return constants.SQLITE_DENY;
    }
    return constants.SQLITE_OK;
  });
  try {
    db.exec(sql);
  } catch (error) {
    if (denied) throw new MigrationPolicyError();
    throw error;
  } finally {
    db.setAuthorizer(null);
  }
}
