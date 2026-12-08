import { DatabaseSync } from "node:sqlite";

// The pinned OpenCode CLI briefly navigates to an invalid "dummy" session with
// --continue. Resume the real native session explicitly; a new app opens home.
export function openCodeResumeArgs(database: string, directory: string): string[] {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(database, { readOnly: true });
    const session = db.prepare(
      "SELECT id FROM session WHERE directory = ? AND parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC LIMIT 1",
    ).get(directory);
    return typeof session?.id === "string" && /^ses_[A-Za-z0-9]+$/.test(session.id)
      ? ["--session", session.id] : [];
  } catch {
    // No database on first use. If native metadata changes, /sessions remains
    // available and the CLI owns its migration/recovery; never write its DB.
    return [];
  } finally {
    db?.close();
  }
}
