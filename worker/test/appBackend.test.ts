// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import {
  databaseError,
  openDatabase,
  snapshotDatabase,
} from "../src/appBackend/database";
import {
  assertSeparateDataRoot,
  databasePath,
  type DatabaseBinding,
} from "../src/appBackend/paths";
import { startBackend } from "../src/appBackend/runner";

const roots: string[] = [];
const cleanups: (() => void | Promise<void>)[] = [];
const fixture = resolve("fixtures/sqlite-notes");
function setup() {
  const root = mkdtempSync(join(tmpdir(), "softbox-sqlite-"));
  roots.push(root);
  const binding = {
    dataRoot: join(root, "data"),
    workspaceId: "workspace-one",
    appId: "app_12345678",
  };
  const migrationsDirectory = join(root, "source/migrations");
  mkdirSync(migrationsDirectory, { recursive: true });
  writeFileSync(
    join(migrationsDirectory, "0001_notes.sql"),
    readFileSync(join(fixture, "migrations/0001_notes.sql")),
  );
  return { binding, migrationsDirectory, root };
}
function open(
  binding: DatabaseBinding,
  migrationsDirectory: string,
  initialize = true,
) {
  const db = openDatabase(binding, { migrationsDirectory, initialize });
  cleanups.push(() => {
    if (db.isOpen) db.close();
  });
  return db;
}
async function launch(
  binding: DatabaseBinding,
  migrationsDirectory: string,
  initialize = true,
  modulePath = join(fixture, "server/backend.ts"),
) {
  if (modulePath === join(fixture, "server/backend.ts")) {
    const wrapper = join(dirname(migrationsDirectory), "backend.mjs");
    writeFileSync(
      wrapper,
      `export { default } from ${JSON.stringify(modulePath)};`,
    );
    modulePath = wrapper;
  }
  const backend = await startBackend({
    binding,
    migrationsDirectory,
    initialize,
    modulePath,
    sourceRoot: dirname(modulePath),
  });
  cleanups.push(backend.close);
  const request = (path: string, body?: unknown) =>
    fetch(backend.url + path, {
      headers: {
        authorization: `Bearer ${backend.token}`,
        "content-type": "application/json",
      },
      ...(body !== undefined
        ? { method: "POST", body: JSON.stringify(body) }
        : {}),
    });
  return { ...backend, request };
}
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("app backend contract 1", () => {
  it("runs a bundled backend artifact with the same validation contract", async () => {
    const { binding, migrationsDirectory } = setup();
    const modulePath = join(dirname(migrationsDirectory), "backend.mjs");
    await build({
      entryPoints: [join(fixture, "server/backend.ts")],
      outfile: modulePath,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
    });
    const backend = await launch(
      binding,
      migrationsDirectory,
      true,
      modulePath,
    );
    expect(
      (await backend.request("/api/notes", { text: "packaged" })).status,
    ).toBe(200);
    expect((await backend.request("/api/notes", { text: "" })).status).toBe(
      400,
    );
    expect(await (await backend.request("/api/notes")).json()).toEqual({
      notes: [{ id: 1, text: "packaged" }],
    });
    await expect(
      startBackend({
        binding: { ...binding, dataRoot: dirname(migrationsDirectory) },
        sourceRoot: dirname(migrationsDirectory),
        modulePath,
        migrationsDirectory,
      }),
    ).rejects.toThrow("outside app source");
  });

  it("persists parameterized writes across child process restarts and rejects database selectors", async () => {
    const { binding, migrationsDirectory } = setup();
    const first = await launch(binding, migrationsDirectory);
    const note = "Robert'); DROP TABLE notes;--";
    expect((await first.request("/api/health")).status).toBe(200);
    expect((await first.request("/api/notes", { text: note })).status).toBe(
      200,
    );
    expect(
      (
        await first.request("/api/notes", {
          text: "oops",
          path: "/tmp/other.sqlite",
        })
      ).status,
    ).toBe(400);
    expect((await first.request("/api/notes?appId=app_87654321")).status).toBe(
      404,
    );
    expect(
      (await first.request("/api/notes", { text: "a".repeat(20_000) })).status,
    ).toBe(400);
    expect((await fetch(first.url + "/api/notes")).status).toBe(403);
    await first.close();
    const second = await launch(binding, migrationsDirectory, false);
    expect(await (await second.request("/api/notes")).json()).toEqual({
      notes: [{ id: 1, text: note }],
    });
  });

  it("separates two apps and two workspace identities, even with identical tables", async () => {
    const { binding, migrationsDirectory } = setup();
    const one = await launch(binding, migrationsDirectory);
    const two = await launch(
      { ...binding, appId: "app_87654321" },
      migrationsDirectory,
    );
    const otherWorkspace = await launch(
      { ...binding, workspaceId: "workspace-two" },
      migrationsDirectory,
    );
    await one.request("/api/notes", { text: "one" });
    await two.request("/api/notes", { text: "two" });
    expect(await (await one.request("/api/notes")).json()).toEqual({
      notes: [{ id: 1, text: "one" }],
    });
    expect(await (await two.request("/api/notes")).json()).toEqual({
      notes: [{ id: 1, text: "two" }],
    });
    expect(await (await otherWorkspace.request("/api/notes")).json()).toEqual({
      notes: [],
    });
    expect(
      (
        await fetch(two.url + "/api/notes", {
          headers: { authorization: `Bearer ${one.token}` },
        })
      ).status,
    ).toBe(403);
  }, 30000);

  it("does not inherit provider credentials or Node injection options", async () => {
    const { root, binding, migrationsDirectory } = setup();
    const modulePath = join(root, "source/environment.mjs");
    writeFileSync(
      modulePath,
      'export default {contractVersion:1, operations:[{method:"GET",path:"/api/env",parse:()=>null,handle:()=>Object.keys(process.env)}]}',
    );
    process.env.SOFTBOX_TEST_SECRET = "must-not-be-inherited";
    try {
      const backend = await launch(
        binding,
        migrationsDirectory,
        true,
        modulePath,
      );
      expect(await (await backend.request("/api/env")).json()).toEqual([
        "NODE_ENV",
      ]);
    } finally {
      delete process.env.SOFTBOX_TEST_SECRET;
    }
  });

  it("rejects traversal, unnormalized roots, source roots and symlink aliases", () => {
    const { root, binding, migrationsDirectory } = setup();
    for (const id of [
      "../escape",
      "a/b",
      "..",
      "a%2fb",
      "",
      "/tmp",
      "app_12345678\0",
    ]) {
      expect(() => databasePath({ ...binding, workspaceId: id })).toThrow();
      expect(() => databasePath({ ...binding, appId: id })).toThrow();
    }
    expect(() => databasePath({ ...binding, dataRoot: "relative" })).toThrow();
    expect(() =>
      databasePath({ ...binding, dataRoot: root + "/../data" }),
    ).toThrow();
    expect(() =>
      assertSeparateDataRoot(join(root, "apps/data"), [join(root, "apps")]),
    ).toThrow();
    symlinkSync(root, binding.dataRoot);
    expect(() => open(binding, migrationsDirectory)).toThrow(
      "Unsafe database path",
    );
  });

  it("initializes idempotently, refuses missing databases on normal startup and preserves corrupt files", () => {
    const { binding, migrationsDirectory } = setup();
    expect(() => open(binding, migrationsDirectory, false)).toThrow(
      "Expected database is missing",
    );
    const db = open(binding, migrationsDirectory);
    db.prepare("INSERT INTO notes(text) VALUES (?)").run("saved");
    db.close();
    const retry = open(binding, migrationsDirectory);
    expect(retry.prepare("SELECT text FROM notes").get()?.text).toBe("saved");
    expect(
      retry.prepare("SELECT count(*) AS n FROM _softbox_migrations").get()?.n,
    ).toBe(1);
    retry.close();
    writeFileSync(databasePath(binding), "corrupt database");
    expect(() => open(binding, migrationsDirectory)).toThrow(
      expect.objectContaining({ code: "DATABASE_CORRUPT" }),
    );
    expect(readFileSync(databasePath(binding), "utf8")).toBe(
      "corrupt database",
    );
  });

  it("rolls back failed migrations and rejects changes to previously applied migrations", () => {
    const { binding, migrationsDirectory } = setup();
    const db = open(binding, migrationsDirectory);
    db.prepare("INSERT INTO notes(text) VALUES (?)").run("retained");
    db.close();
    const file = join(migrationsDirectory, "0002_failure.sql");
    writeFileSync(
      file,
      "CREATE TABLE pending(id INTEGER); INSERT INTO missing VALUES (1);",
    );
    expect(() => open(binding, migrationsDirectory)).toThrow(
      expect.objectContaining({ code: "MIGRATION_FAILED" }),
    );
    const raw = new DatabaseSync(databasePath(binding));
    try {
      expect(raw.prepare("SELECT text FROM notes").get()?.text).toBe(
        "retained",
      );
      expect(
        raw
          .prepare("SELECT name FROM sqlite_master WHERE name='pending'")
          .get(),
      ).toBeUndefined();
      expect(
        raw.prepare("SELECT count(*) AS n FROM _softbox_migrations").get()?.n,
      ).toBe(1);
    } finally {
      raw.close();
    }
    writeFileSync(file, "CREATE TABLE pending(id INTEGER);");
    open(binding, migrationsDirectory).close();
    writeFileSync(file, "CREATE TABLE different(id INTEGER);");
    expect(() => open(binding, migrationsDirectory)).toThrow(
      expect.objectContaining({ code: "MIGRATION_CHANGED" }),
    );
  });

  it("enforces foreign keys, bounds lock waits, and classifies disk and corruption errors", () => {
    const { binding, migrationsDirectory } = setup();
    const db = open(binding, migrationsDirectory);
    expect(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
    expect(db.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
    const other = open(binding, migrationsDirectory);
    db.exec("BEGIN IMMEDIATE");
    const started = Date.now();
    try {
      other.prepare("INSERT INTO notes(text) VALUES (?)").run("blocked");
      throw new Error("Expected lock failure");
    } catch (error) {
      expect(databaseError(error).code).toBe("DATABASE_BUSY");
    } finally {
      db.exec("ROLLBACK");
    }
    expect(Date.now() - started).toBeLessThan(2500);
    expect(databaseError({ errcode: 13 }).code).toBe("DATABASE_FULL");
    expect(databaseError({ errcode: 11 }).code).toBe("DATABASE_CORRUPT");
  });

  it("backs up an open WAL database consistently without uncommitted writes or overwrites", async () => {
    const { root, binding, migrationsDirectory } = setup();
    const db = open(binding, migrationsDirectory);
    db.exec("PRAGMA wal_autocheckpoint=0");
    db.prepare("INSERT INTO notes(text) VALUES (?)").run("committed in WAL");
    const writer = open(binding, migrationsDirectory);
    writer.exec("BEGIN IMMEDIATE");
    writer.prepare("INSERT INTO notes(text) VALUES (?)").run("not committed");
    const destination = join(root, "backups/check.sqlite");
    await expect(snapshotDatabase(db, "relative.sqlite")).rejects.toMatchObject(
      { code: "SNAPSHOT_INVALID_PATH" },
    );
    db.exec("BEGIN");
    await expect(snapshotDatabase(db, destination)).rejects.toMatchObject({
      code: "SNAPSHOT_BUSY",
    });
    db.exec("ROLLBACK");
    await snapshotDatabase(db, destination);
    const copy = new DatabaseSync(destination, { readOnly: true });
    try {
      expect(copy.prepare("SELECT text FROM notes").all()).toEqual([
        { text: "committed in WAL" },
      ]);
      expect(
        copy.prepare("PRAGMA integrity_check").get()?.integrity_check,
      ).toBe("ok");
    } finally {
      copy.close();
      writer.exec("COMMIT");
    }
    expect(db.prepare("SELECT count(*) AS n FROM notes").get()?.n).toBe(2);
    await expect(snapshotDatabase(db, destination)).rejects.toMatchObject({
      code: "SNAPSHOT_EXISTS",
    });
  });
});
