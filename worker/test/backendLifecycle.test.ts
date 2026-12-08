// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  cp,
  writeFile,
  rm,
  readFile,
  readdir,
  chmod,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildBackendArtifact, artifactRoot } from "../src/appBackend/artifact";
import {
  BackendLifecycle,
  type BackendRegistry,
  type BackendVersion,
} from "../src/appBackend/lifecycle";
import { databasePath } from "../src/appBackend/paths";
import { createDesktopGateway } from "../src/hosted/desktopGateway";
import { backendRoute } from "../src/shared/backendRoute";
import type { Server } from "node:http";

const roots: string[] = [];
const services: BackendLifecycle[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
  for (const service of services.splice(0)) await service.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "backend-lifecycle-"));
  roots.push(root);
  const dataRoot = join(root, "data");
  const appRoot = join(root, "source");
  await cp(resolve("fixtures/sqlite-notes"), appRoot, { recursive: true });
  // Bundle the real fixture backend; its relative platform contract import is
  // replaced by an absolute import only in this isolated test workspace.
  await writeFile(join(appRoot, "tsconfig.json"), "{}");
  const source = await readFile(join(appRoot, "server/backend.ts"), "utf8");
  await writeFile(
    join(appRoot, "server/backend.ts"),
    source.replace(
      '"../../../worker/src/appBackend/contract"',
      JSON.stringify(resolve("worker/src/appBackend/contract.ts")),
    ),
  );
  const versions = new Map<string, BackendVersion>();
  const makeVersion = async (
    id: string,
    migration?: string,
    backend?: string,
  ) => {
    if (migration)
      await writeFile(join(appRoot, "migrations/0002_change.sql"), migration);
    if (backend) await writeFile(join(appRoot, "server/backend.ts"), backend);
    const digest = await buildBackendArtifact({
      appRoot,
      projectRoot: resolve("."),
      dataRoot,
      declaration: {
        contractVersion: 1,
        entry: "server/backend.ts",
        migrations: "migrations",
      },
      frontend: [Buffer.from(id)],
    });
    const version = { id, digest };
    versions.set(id, version);
    return version;
  };
  let active = await makeVersion("v1");
  let failCommit = false;
  let committedButLost = false;
  const registry: BackendRegistry = {
    resolve: async (appId, id) => {
      if (appId !== "app_test1234" || !versions.has(id))
        throw new Error("Registered backend version not found");
      return { active, selected: versions.get(id)! };
    },
    activate: async (_appId, id, expected) => {
      if (active.id !== expected) throw new Error("CAS conflict");
      if (failCommit) throw new Error("Central metadata unavailable");
      active = versions.get(id)!;
      if (committedButLost) throw new Error("Response lost");
    },
  };
  const create = (idleMs?: number) => {
    const service = new BackendLifecycle({
      dataRoot,
      workspaceId: "test-workspace",
      registry,
      idleMs,
    });
    services.push(service);
    return service;
  };
  const service = create();
  const appId = "app_test1234";
  await service.initialize(appId, active.digest);
  const request = async (
    instance: BackendLifecycle,
    version: string,
    mode: "live" | "preview",
    text?: string,
  ) => {
    const result = await instance.request(
      appId,
      version,
      mode,
      text ? "POST" : "GET",
      "/api/notes",
      text ? JSON.stringify({ text }) : undefined,
    );
    expect(result.status).toBe(200);
    return JSON.parse(result.body);
  };
  return {
    root,
    appRoot,
    dataRoot,
    appId,
    service,
    create,
    request,
    makeVersion,
    versions,
    registry,
    current: () => active,
    failCommit: (value = true) => {
      failCommit = value;
    },
    loseCommit: () => {
      committedButLost = true;
    },
  };
}
test("immutable frontend/backend versions isolate previews and preserve intervening live writes during promotion/restart", async () => {
  const f = await fixture();
  await f.request(f.service, "v1", "live", "original");
  await f.makeVersion("v2", "ALTER TABLE notes ADD COLUMN tag TEXT;");
  await f.request(f.service, "v2", "preview", "preview-only");
  await f.request(f.service, "v1", "live", "written after snapshot");
  expect(
    (await f.request(f.service, "v1", "live")).notes.map((n: any) => n.text),
  ).toEqual(["original", "written after snapshot"]);
  // Mutable source changes cannot affect either captured version.
  await writeFile(
    join(f.appRoot, "server/backend.ts"),
    "throw new Error('edited source');",
  );
  await f.service.promote(f.appId, "v2");
  expect(f.current().id).toBe("v2");
  expect(
    (await f.request(f.service, "v2", "live")).notes.map((n: any) => n.text),
  ).toEqual(["original", "written after snapshot"]);
  expect(
    (await f.request(f.service, "v2", "preview")).notes.map((n: any) => n.text),
  ).toEqual(["original", "preview-only"]);
  await expect(
    f.request(f.service, "v1", "live", "stale write"),
  ).rejects.toThrow("no longer active");
  await f.service.close();
  const restarted = f.create();
  expect((await f.request(restarted, "v2", "live")).notes).toHaveLength(2);
  await restarted.promote(f.appId, "v2"); // idempotent
  await expect(restarted.promote(f.appId, "v1")).rejects.toThrow(); // missing applied migration
  expect((await f.request(restarted, "v2", "live")).notes).toHaveLength(2);
  const backups = join(
    f.dataRoot,
    "workspaces/test-workspace/apps",
    f.appId,
    "backups",
  );
  expect(
    (await readdir(backups)).filter((n) => n.endsWith(".sqlite")),
  ).toHaveLength(1);
  const backup = new DatabaseSync(
    join(backups, (await readdir(backups)).find((n) => n.endsWith(".sqlite"))!),
    { readOnly: true },
  );
  expect(backup.prepare("SELECT count(*) AS n FROM notes").get()?.n).toBe(2);
  backup.close();
}, 30000);

test("promotes a notes field with a default and CHECK without changing existing rows", async () => {
  const f = await fixture();
  await f.request(f.service, "v1", "live", "before preview");
  await f.makeVersion(
    "v2",
    "ALTER TABLE notes ADD COLUMN extra TEXT NOT NULL DEFAULT '' CHECK(length(extra)<=2000);",
  );
  await f.request(f.service, "v2", "preview");
  await f.request(f.service, "v1", "live", "after preview");
  await f.service.promote(f.appId, "v2");
  expect(f.current().id).toBe("v2");
  const db = new DatabaseSync(
    databasePath({
      dataRoot: f.dataRoot,
      workspaceId: "test-workspace",
      appId: f.appId,
    }),
  );
  try {
    expect(
      db.prepare("SELECT text,extra FROM notes ORDER BY id").all(),
    ).toEqual([
      { text: "before preview", extra: "" },
      { text: "after preview", extra: "" },
    ]);
    db.prepare("UPDATE notes SET extra=? WHERE id=1").run("Saved note");
    expect(() =>
      db.prepare("UPDATE notes SET extra=? WHERE id=1").run("x".repeat(2001)),
    ).toThrow();
  } finally {
    db.close();
  }
}, 30000);
test("promotes append-only data migrations once while preserving writes made after preview", async () => {
  const f = await fixture();
  await f.request(f.service, "v1", "live", "existing");
  await f.makeVersion("v2", "INSERT INTO notes(text) VALUES('new record');");
  expect((await f.request(f.service,"v2","preview")).notes.map((n: any)=>n.text)).toEqual(["existing","new record"]);
  await f.request(f.service,"v1","live","written after preview");
  await f.service.promote(f.appId,"v2");
  await f.service.promote(f.appId,"v2");
  expect((await f.request(f.service,"v2","live")).notes.map((n: any)=>n.text)).toEqual(["existing","written after preview","new record"]);
  await f.service.close();
  expect((await f.request(f.create(),"v2","live")).notes).toHaveLength(3);
},30000);

test("promotes a nullable project relationship without losing existing or post-preview rows", async () => {
  const f = await fixture();
  await f.request(f.service, "v1", "live", "before preview");
  await f.makeVersion(
    "v2",
    `
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
    ALTER TABLE notes ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;
    CREATE INDEX notes_project_id ON notes(project_id);
  `,
  );
  await f.request(f.service, "v2", "preview", "preview only");
  await f.request(f.service, "v1", "live", "after preview");
  await f.service.promote(f.appId, "v2");
  expect(f.current().id).toBe("v2");
  const live = await f.request(f.service, "v2", "live");
  expect(live.notes.map((n: any) => n.text).sort()).toEqual([
    "after preview",
    "before preview",
  ]);
  const db = new DatabaseSync(
    databasePath({
      dataRoot: f.dataRoot,
      workspaceId: "test-workspace",
      appId: f.appId,
    }),
  );
  try {
    db.exec("PRAGMA foreign_keys=ON");
    expect(db.prepare("SELECT project_id FROM notes").all()).toEqual([
      { project_id: null },
      { project_id: null },
    ]);
    db.exec(
      "INSERT INTO projects VALUES (1, 'Test project'); UPDATE notes SET project_id=1",
    );
    expect(() => db.exec("UPDATE notes SET project_id=999")).toThrow();
    db.exec("DELETE FROM projects WHERE id=1");
    expect(db.prepare("SELECT project_id FROM notes").all()).toEqual([
      { project_id: null },
      { project_id: null },
    ]);
  } finally {
    db.close();
  }
}, 30000);

test("a new constraint invalidated by a later live write fails before journaling", async () => {
  const f = await fixture();
  await f.request(f.service, "v1", "live", "short");
  await f.makeVersion(
    "v2",
    "ALTER TABLE notes ADD COLUMN extra TEXT DEFAULT '' CHECK(length(text)<10);",
  );
  await f.request(f.service, "v2", "preview");
  await f.request(f.service, "v1", "live", "longer than the new constraint");
  await expect(f.service.promote(f.appId, "v2")).rejects.toThrow(
    "Migration failed",
  );
  expect(f.current().id).toBe("v1");
  expect((await f.request(f.service, "v1", "live")).notes).toHaveLength(2);
  const root = dirname(
    dirname(
      databasePath({
        dataRoot: f.dataRoot,
        workspaceId: "test-workspace",
        appId: f.appId,
      }),
    ),
  );
  expect(await readdir(root)).not.toContain("promotion.json");
}, 30000);

test("destructive and failed candidate migrations never alter live data", async () => {
  const f = await fixture();
  await f.request(f.service, "v1", "live", "keep");
  await f.makeVersion(
    "broken",
    "CREATE TABLE new_table (id INTEGER); INVALID SQL;",
  );
  await expect(f.request(f.service, "broken", "preview")).rejects.toThrow(
    "Migration failed",
  );
  await f.makeVersion("destructive", "DELETE FROM notes;");
  expect(
    (await f.request(f.service, "destructive", "preview")).notes,
  ).toHaveLength(0);
  await expect(f.service.promote(f.appId, "destructive")).rejects.toThrow(
    "additive",
  );
  expect(f.current().id).toBe("v1");
  expect((await f.request(f.service, "v1", "live")).notes[0].text).toBe("keep");
}, 30000);

test("promotion journals recover after interrupted central commit without restoring stale data", async () => {
  const f = await fixture();
  await f.makeVersion("v2", "CREATE TABLE labels (name TEXT);");
  await f.request(f.service, "v2", "preview");
  await f.request(f.service, "v1", "live", "latest write");
  f.failCommit();
  await expect(f.service.promote(f.appId, "v2")).rejects.toThrow(
    "Central metadata",
  );
  expect(f.current().id).toBe("v1");
  await expect(f.request(f.service, "v1", "live")).rejects.toThrow(
    "Central metadata",
  );
  await f.service.close();
  f.failCommit(false);
  const restarted = f.create();
  await restarted.promote(f.appId, "v2");
  expect((await f.request(restarted, "v2", "live")).notes[0].text).toBe(
    "latest write",
  );
}, 30000);

test("a queued promotion reconciles a lost successful commit response without activating twice", async () => {
  const f = await fixture();
  await f.makeVersion("v2", "CREATE TABLE labels (name TEXT);");
  await f.request(f.service, "v2", "preview");
  f.loseCommit();
  const activate = vi.spyOn(f.registry, "activate");
  const result = await Promise.allSettled([
    f.service.promote(f.appId, "v2"),
    f.service.promote(f.appId, "v2"),
  ]);
  expect(result.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
  expect(activate).toHaveBeenCalledTimes(1);
  expect(f.current().id).toBe("v2");
  await f.service.close();
  const restarted = f.create();
  expect((await f.request(restarted, "v2", "live")).notes).toEqual([]);
}, 30000);

test("development gateway enforces origin, registered IDs and bounded operations", async () => {
  const f = await fixture();
  const server = createDesktopGateway({
    staticDir: f.root,
    storagePort: 1,
    bucket: "test",
    backends: f.service,
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const url = `${origin}/__softbox/app-backend/${f.appId}/v1/live/api/notes`;
  const headers = {
    Authorization: "Bearer test-token",
    "x-softbox-workspace": "test-workspace",
    "x-softbox-user": "alice",
    Origin: origin,
    "Content-Type": "application/json",
  };
  expect(
    (
      await fetch(url, {
        method: "POST",
        headers: { ...headers, Origin: "https://evil.invalid" },
        body: '{"text":"no"}',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "hosted note" }),
      })
    ).status,
  ).toBe(200);
  expect(
    ((await (await fetch(url, { headers })).json()) as any).notes[0].text,
  ).toBe("hosted note");
  expect(
    (await fetch(url.replace("v1/", "unknown/"), { headers })).status,
  ).toBe(409);
  expect(
    (await fetch(url.replace(f.appId, "app_unknown123"), { headers })).status,
  ).toBe(409);
  expect((await fetch(url + "?path=/other.sqlite", { headers })).status).toBe(
    400,
  );
  expect(
    (
      await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "x".repeat(13000) }),
      })
    ).status,
  ).toBe(413);
  expect(
    backendRoute("/__softbox/app-backend/app_test1234/v1/live/api/../secret"),
  ).toBeNull();
  // Unregistration denies requests, while persistent data is retained.
  f.versions.delete("v1");
  expect((await fetch(url, { headers })).status).toBe(409);
  expect(
    await readFile(
      databasePath({
        dataRoot: f.dataRoot,
        workspaceId: "test-workspace",
        appId: f.appId,
      }),
    ),
  ).toBeTruthy();
}, 30000);

test("artifact tampering and missing expected databases fail closed", async () => {
  const f = await fixture();
  await f.service.close();
  await chmod(
    join(artifactRoot(f.dataRoot, f.current().digest), "backend.mjs"),
    0o600,
  );
  await writeFile(
    join(artifactRoot(f.dataRoot, f.current().digest), "backend.mjs"),
    "export default {};",
  );
  await expect(f.request(f.create(), "v1", "live")).rejects.toThrow(
    "artifact changed",
  );
}, 15000);

test("same-schema rollback is allowed, while stale preview schemas and missing live databases are rejected", async () => {
  const f = await fixture();
  await f.makeVersion("v2");
  await f.service.promote(f.appId, "v2");
  await f.request(f.service, "v2", "live", "preserved on rollback");
  await f.service.promote(f.appId, "v1");
  expect((await f.request(f.service, "v1", "live")).notes[0].text).toBe(
    "preserved on rollback",
  );
  await f.makeVersion("v3", "CREATE TABLE labels (name TEXT);");
  await f.request(f.service, "v3", "preview");
  await f.makeVersion("v4", "CREATE TABLE labels (name TEXT);");
  await f.service.promote(f.appId, "v4");
  await expect(f.service.promote(f.appId, "v3")).rejects.toThrow(
    "changed since preview",
  );
  await f.service.close();
  const path = databasePath({
    dataRoot: f.dataRoot,
    workspaceId: "test-workspace",
    appId: f.appId,
  });
  await rm(path);
  await expect(f.request(f.create(), "v4", "live")).rejects.toThrow("missing");
}, 30000);

test("failed candidate health against current live records leaves an explicit recoverable promotion", async () => {
  const f = await fixture();
  const backend = await readFile(join(f.appRoot, "server/backend.ts"), "utf8");
  await f.makeVersion(
    "v2",
    "CREATE TABLE labels (name TEXT);",
    backend.replace(
      'db.prepare("SELECT count(*) AS count FROM notes").get() !== undefined',
      'Number(db.prepare("SELECT count(*) AS count FROM notes").get()?.count) === 0',
    ),
  );
  await f.request(f.service, "v2", "preview");
  await f.request(f.service, "v1", "live", "new live record");
  await expect(f.service.promote(f.appId, "v2")).rejects.toThrow(
    "health check failed",
  );
  expect(f.current().id).toBe("v1");
  await expect(f.request(f.service, "v1", "live")).rejects.toThrow(
    "health check failed",
  );
  const db = new DatabaseSync(
    databasePath({
      dataRoot: f.dataRoot,
      workspaceId: "test-workspace",
      appId: f.appId,
    }),
    { readOnly: true },
  );
  expect(db.prepare("SELECT text FROM notes").get()?.text).toBe(
    "new live record",
  );
  db.close();
}, 30000);

test("captured backend source excludes databases, secrets, backup trees and symlink aliases", async () => {
  const f = await fixture();
  const { readLiveAppFiles } = await import("../src/filesystem");
  const { symlink } = await import("node:fs/promises");
  await mkdir(join(f.appRoot, "server/backups"));
  await writeFile(
    join(f.appRoot, "server/backups/records.json"),
    '{"private":"record"}',
  );
  await writeFile(
    join(f.appRoot, "server/.env.json"),
    '{"secret":"credential"}',
  );
  await writeFile(join(f.appRoot, "src/records.sqlite"), "not source");
  await symlink(
    join(f.appRoot, "server/backups/records.json"),
    join(f.appRoot, "src/alias.json"),
  );
  const files = await readLiveAppFiles(f.appRoot);
  expect(files.some((f) => f.path === "server/backend.ts")).toBe(true);
  expect(files.some((f) => f.path === "migrations/0001_notes.sql")).toBe(true);
  expect(files.some((f) => /backups|\.env|sqlite$|alias/.test(f.path))).toBe(
    false,
  );
});

test("idle supervision stops and restarts a version without losing its database", async () => {
  const f = await fixture();
  const source = await readFile(join(f.appRoot, "server/backend.ts"), "utf8");
  await f.makeVersion(
    "v2",
    undefined,
    source.replace(
      "operations: [",
      `operations: [{ method: "GET", path: "/api/process", parse: () => undefined, handle: () => ({ pid: process.pid }) },`,
    ),
  );
  await f.service.promote(f.appId, "v2");
  await f.service.close();
  const idle = f.create(50);
  await f.request(idle, "v2", "live", "retained through idle shutdown");
  const first = JSON.parse(
    (await idle.request(f.appId, "v2", "live", "GET", "/api/process")).body,
  ).pid;
  await new Promise((resolve) => setTimeout(resolve, 300));
  const second = JSON.parse(
    (await idle.request(f.appId, "v2", "live", "GET", "/api/process")).body,
  ).pid;
  expect(second).not.toBe(first);
  expect((await f.request(idle, "v2", "live")).notes[0].text).toBe(
    "retained through idle shutdown",
  );
}, 30000);

test("queues same-runtime app requests while keeping competing runtimes locked out", async () => {
  const f=await fixture();
  const original=f.registry.resolve;
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve});
  const gate=new Promise<void>(resolve=>{release=resolve});
  let first=true;
  f.registry.resolve=async(...args)=>{
    if(first){first=false;entered();await gate;}
    return original(...args);
  };
  const one=f.request(f.service,"v1","live","first write");
  await started;
  let settled=false;
  const two=f.request(f.service,"v1","live","second write").finally(()=>{settled=true});
  // Observe any failure immediately so a broken implementation cannot hide an
  // unhandled rejection while the first operation is intentionally held open.
  const combined=Promise.all([one,two]);combined.catch(()=>{});
  try {
    await expect(f.request(f.create(),"v1","live")).rejects.toThrow("already starting or running");
    expect(settled).toBe(false);
  } finally { release(); }
  await combined;
  expect((await f.request(f.service,"v1","live")).notes.map((note:any)=>note.text)).toEqual(["first write","second write"]);
},30000);

test("shutdown drains an in-flight promotion before closing its children", async () => {
  const f = await fixture();
  await f.request(f.service, "v1", "live", "keep through shutdown");
  await f.makeVersion("v2");
  const promotion = f.service.promote(f.appId, "v2");
  await Promise.all([promotion, f.service.close()]);
  expect(f.current().id).toBe("v2");
  await expect(f.request(f.service, "v2", "live")).rejects.toThrow("stopping");
  expect((await f.request(f.create(), "v2", "live")).notes[0].text).toBe(
    "keep through shutdown",
  );
}, 30000);

test("encrypted backup uploads, verifies a separate restore and scopes retention; failures preserve live data and older backups", async () => {
  const {
    uploadRecoveryBackup,
    restoreRecoveryBackup,
    backupPrefix,
    createRecoveryBackup,
  } = await import("../src/appBackend/recovery");
  const f = await fixture();
  const binding = {
    dataRoot: f.dataRoot,
    workspaceId: "test-workspace",
    appId: f.appId,
  };
  await f.request(f.service, "v1", "live", "private saved record");
  const key = "ab".repeat(32);
  const prefix = backupPrefix(binding);
  const oldKey = `${prefix}1-12345678-1234-1234-1234-123456789abc.sbbackup`;
  const unrelated = "softbox-backups/v1/other/app_x/old.sbbackup";
  const objects = new Map<string, Buffer>([
    [oldKey, Buffer.from("old")],
    [unrelated, Buffer.from("keep")],
  ]);
  let fail = false;
  const store = {
    put: async (name: string, bytes: Buffer) => {
      if (fail) throw new Error("offline");
      objects.set(name, bytes);
    },
    get: async (name: string) => objects.get(name)!,
    list: async () =>
      [...objects.keys()].map((key) => ({ key, modified: new Date(0) })),
    delete: async (name: string) => {
      objects.delete(name);
    },
  };
  const result = await uploadRecoveryBackup(
    store,
    binding,
    f.current(),
    key,
    30,
  );
  expect(objects.has(oldKey)).toBe(false);
  expect(objects.has(unrelated)).toBe(true);
  const bytes = objects.get(result.objectKey)!;
  expect(bytes.includes(Buffer.from("private saved record"))).toBe(false);
  const restored = join(f.root, "recovered");
  const report = await restoreRecoveryBackup(bytes, key, restored, binding);
  expect(report.inventory).toContainEqual({ table: "notes", rows: "1" });
  const recoveredRuntime = new BackendLifecycle({
    dataRoot: restored,
    workspaceId: binding.workspaceId,
    registry: f.registry,
  });
  services.push(recoveredRuntime);
  expect((await f.request(recoveredRuntime, "v1", "live")).notes[0].text).toBe(
    "private saved record",
  );
  await recoveredRuntime.close();
  const db = new DatabaseSync(
    databasePath({ ...binding, dataRoot: restored }),
    { readOnly: true },
  );
  try {
    expect(db.prepare("SELECT text FROM notes").get()!.text).toBe(
      "private saved record",
    );
  } finally {
    db.close();
  }
  await expect(
    restoreRecoveryBackup(bytes, key, f.dataRoot, binding),
  ).rejects.toThrow();
  await expect(
    restoreRecoveryBackup(
      bytes,
      "cd".repeat(32),
      join(f.root, "wrong-key"),
      binding,
    ),
  ).rejects.toThrow();
  await expect(
    restoreRecoveryBackup(bytes, key, join(f.root, "wrong-owner"), {
      ...binding,
      workspaceId: "other",
    }),
  ).rejects.toThrow("identity mismatch");
  const damaged = Buffer.from(bytes);
  damaged[damaged.length - 1] ^= 1;
  await expect(
    restoreRecoveryBackup(damaged, key, join(f.root, "corrupt"), binding),
  ).rejects.toThrow();
  const corruptStore = {
    ...store,
    get: async () => Buffer.from("truncated upload"),
    delete: vi.fn(store.delete),
  };
  await expect(
    uploadRecoveryBackup(corruptStore, binding, f.current(), key, 30),
  ).rejects.toThrow("verification failed");
  expect(corruptStore.delete).not.toHaveBeenCalled();
  fail = true;
  await expect(
    uploadRecoveryBackup(store, binding, f.current(), key, 30),
  ).rejects.toThrow("offline");
  expect(objects.has(result.objectKey)).toBe(true);
  expect((await f.request(f.service, "v1", "live")).notes).toHaveLength(1);
  await f.makeVersion("v2", "ALTER TABLE notes ADD COLUMN later TEXT;");
  await expect(
    createRecoveryBackup(binding, f.versions.get("v2")!, key),
  ).rejects.toThrow("migration ledger");
  const promotion = join(
    dirname(dirname(databasePath(binding))),
    "promotion.json",
  );
  await writeFile(promotion, "{}");
  await expect(createRecoveryBackup(binding, f.current(), key)).rejects.toThrow(
    "pending promotion",
  );
  await rm(promotion);
}, 30000);

test("runtime preflight rejects incompatible retained contracts without touching database bytes", async () => {
  const { checkInstalledBackends } =
    await import("../src/appBackend/compatibility");
  const f = await fixture();
  await f.request(f.service, "v1", "live", "preserved");
  await f.service.close();
  const path = databasePath({
    dataRoot: f.dataRoot,
    workspaceId: "test-workspace",
    appId: f.appId,
  });
  const before = await readFile(path);
  await checkInstalledBackends(f.dataRoot);
  const metadata = join(
    artifactRoot(f.dataRoot, f.current().digest),
    "checksums.json",
  );
  await chmod(metadata, 0o600);
  const value = JSON.parse(await readFile(metadata, "utf8"));
  // Phase 3 bundles omit contract metadata but retain the same digest format.
  const legacyMetadata = { ...value };
  delete legacyMetadata.contractVersion;
  await writeFile(metadata, JSON.stringify(legacyMetadata));
  await checkInstalledBackends(f.dataRoot);
  value.contractVersion = 2;
  await writeFile(metadata, JSON.stringify(value));
  await expect(checkInstalledBackends(f.dataRoot)).rejects.toThrow(
    "incompatible",
  );
  expect(await readFile(path)).toEqual(before);
});
