// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { executeAutomaticMigration } from "../src/appBackend/automaticMigration";
function execute(db: DatabaseSync, sql: string) {
  db.exec("BEGIN IMMEDIATE");
  try {
    executeAutomaticMigration(db, sql);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
test("adds records and related records without changing earlier rows", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE contacts(id INTEGER PRIMARY KEY,name TEXT);INSERT INTO contacts VALUES(1,'Keep');CREATE TABLE deals(id INTEGER PRIMARY KEY,contact_id INTEGER REFERENCES contacts(id));",
    );
    execute(
      db,
      "INSERT INTO contacts(name) VALUES('New');INSERT INTO deals(contact_id) SELECT id FROM contacts WHERE name='New';",
    );
    expect(db.prepare("SELECT * FROM contacts ORDER BY id").all()).toEqual([
      { id: 1, name: "Keep" },
      { id: 2, name: "New" },
    ]);
    expect(db.prepare("SELECT contact_id FROM deals").get()?.contact_id).toBe(
      2,
    );
    execute(
      db,
      "CREATE TABLE labels(id INTEGER PRIMARY KEY,name TEXT);INSERT INTO labels(name) VALUES('First');ALTER TABLE contacts ADD COLUMN note TEXT;",
    );
    expect(db.prepare("SELECT name FROM labels").get()?.name).toBe("First");
  } finally {
    db.close();
  }
});
test.each([
  "UPDATE contacts SET name='Lost' WHERE id=1;",
  "DELETE FROM contacts WHERE id=1;",
  "INSERT OR REPLACE INTO contacts(id,name) VALUES(1,'Lost');",
])(
  "rejects a triggered rewrite and rolls back all inserted rows: %s",
  (body) => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        "CREATE TABLE contacts(id INTEGER PRIMARY KEY,name TEXT);INSERT INTO contacts VALUES(1,'Keep');CREATE TABLE incoming(id INTEGER);CREATE TRIGGER rewrite AFTER INSERT ON incoming BEGIN " +
          body +
          " END;",
      );
      expect(() => execute(db, "INSERT INTO incoming VALUES(1);")).toThrow();
      expect(db.prepare("SELECT * FROM contacts").all()).toEqual([
        { id: 1, name: "Keep" },
      ]);
      expect(db.prepare("SELECT * FROM incoming").all()).toEqual([]);
    } finally {
      db.close();
    }
  },
);
test("rejects implicit replacement rules on existing tables", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE contacts(id INTEGER PRIMARY KEY,name TEXT UNIQUE ON CONFLICT REPLACE);INSERT INTO contacts VALUES(1,'Keep');",
    );
    expect(() =>
      execute(db, "INSERT INTO contacts VALUES(2,'Keep');"),
    ).toThrow();
    expect(db.prepare("SELECT * FROM contacts").all()).toEqual([
      { id: 1, name: "Keep" },
    ]);
  } finally {
    db.close();
  }
});
test("supports ordinary auto-increment inserts while leaving prior records intact", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE records(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT);INSERT INTO records(label) VALUES('Keep');",
    );
    execute(db, "INSERT INTO records(label) VALUES('New');");
    expect(db.prepare("SELECT * FROM records ORDER BY id").all()).toEqual([
      { id: 1, label: "Keep" },
      { id: 2, label: "New" },
    ]);
  } finally {
    db.close();
  }
});
