// @vitest-environment node
import { expect, test } from "vitest";
import {
  assertAdditiveSql,
  MigrationPolicyError,
} from "../src/appBackend/migrationPolicy";
test.each([
  "ALTER TABLE contacts ADD COLUMN notes TEXT NOT NULL DEFAULT '' CHECK(length(notes)<=2000);",
  "ALTER TABLE tasks ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;",
  "ALTER\nTABLE contacts ADD notes TEXT DEFAULT 'semi; -- not a comment /* either */';",
  "ALTER TABLE \"contacts\" ADD COLUMN \"last note\" VARCHAR(2000) NOT NULL DEFAULT 'It''s empty;';",
  "ALTER TABLE [contacts] ADD [count] INTEGER NOT NULL DEFAULT 0 CHECK([count]>=0);",
  "ALTER TABLE `contacts` ADD `enabled` BOOLEAN DEFAULT TRUE;",
  "CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL); CREATE INDEX IF NOT EXISTS project_names ON projects(name);",
  "CREATE TABLE labels (name TEXT DEFAULT 'AS; SELECT; DROP TABLE notes;');",
  "CREATE INDEX names ON contacts(lower(name)) WHERE name IS NOT NULL;",
  "-- no-op\n /* comment */ ;",
  "INSERT INTO contacts (name,email) VALUES ('New person','new@example.com');",
  "INSERT OR IGNORE INTO contacts(id,name) VALUES(4,'New person');",
  "INSERT INTO deals(title,contact_id) SELECT 'New deal',id FROM contacts WHERE email='new@example.com' ORDER BY id LIMIT 1;",
])("accepts additive SQL definitions: %s", (sql) => {
  expect(() => assertAdditiveSql(sql)).not.toThrow();
});
test.each([
  "ALTER TABLE contacts DROP COLUMN email;",
  "ALTER TABLE contacts RENAME TO lost;",
  "ALTER TABLE contacts ADD notes TEXT; DELETE FROM contacts;",
  "ALTER TABLE contacts ADD notes TEXT DEFAULT ';'; /* gap */ UPDATE contacts SET name='lost';",
  "CREATE TABLE copy AS SELECT * FROM contacts;",
  "CREATE VIRTUAL TABLE search USING fts5(name);",
  "CREATE TRIGGER delete_all AFTER INSERT ON contacts BEGIN DELETE FROM contacts; END;",
  "CREATE UNIQUE INDEX names ON contacts(name);",
  "ALTER TABLE contacts ADD calculated AS (name);",
  "ALTER TABLE contacts ADD calculated TEXT GENERATED ALWAYS AS (name);",
  "ALTER TABLE _softbox_migrations ADD changed TEXT;",
  'ALTER TABLE "_softbox_migrations" ADD changed TEXT;',
  "CREATE TABLE sqlite_spoof (id INTEGER);",
  "CREATE INDEX ledger ON _softbox_migrations(name);",
  "ATTACH DATABASE 'external' AS other;",
  "PRAGMA writable_schema=ON;",
  "ALTER TABLE main.contacts ADD notes TEXT;",
  "ALTER TABLE contacts ADD notes TEXT DEFAULT 'unterminated",
  "ALTER TABLE contacts ADD notes TEXT; /* unterminated",
  "INSERT OR REPLACE INTO contacts(id,name) VALUES(1,'lost');",
  "REPLACE INTO contacts(id,name) VALUES(1,'lost');",
  "INSERT INTO contacts(id,name) VALUES(1,'lost') ON CONFLICT(id) DO UPDATE SET name='lost';",
  "INSERT INTO _softbox_migrations VALUES('fake','fake');",
  "INSERT INTO main.contacts VALUES(1,'ambiguous');",
  "CREATE TABLE conflicts(id INTEGER UNIQUE ON CONFLICT REPLACE);",
])("rejects destructive, unsupported or ambiguous SQL: %s", (sql) => {
  expect(() => assertAdditiveSql(sql)).toThrow(MigrationPolicyError);
});
