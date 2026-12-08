// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  symlink,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createAppReadAccess,
  APP_DATA_REFRESH_MS,
  type AppReadAccess,
} from "../../src/runner/appReadAccess";
import { databasePath } from "../../src/appBackend/paths";

const roots: string[] = [];
const views: AppReadAccess[] = [];
const connections: DatabaseSync[] = [];
afterEach(async () => {
  await Promise.all(views.splice(0).map((view) => view.close()));
  for (const connection of connections.splice(0)) connection.close();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
  vi.useRealTimers();
});
const snake = { appId: "app_11111111", name: "Snake", slug: "snake" };
const crm = { appId: "app_22222222", name: "CRM", slug: "crm" };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "app-read-access-"));
  roots.push(root);
  const config = {
    format: 1 as const,
    provider: "vps" as const,
    root,
    runnerVersion: "test",
    toolchainImage: `sha256:${"a".repeat(64)}`,
    registryHosts: [],
  };
  for (const app of [snake, crm]) {
    await mkdir(join(root, "workspaces", app.appId, "src"), {
      recursive: true,
    });
    await writeFile(
      join(root, "workspaces", app.appId, "src", "App.tsx"),
      app.name,
    );
  }
  const path = databasePath({
    dataRoot: join(root, "volumes", crm.appId, "backend"),
    workspaceId: "machine",
    appId: crm.appId,
  });
  await mkdir(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  connections.push(db);
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE contacts (name TEXT); INSERT INTO contacts VALUES ('Fixture contact')",
  );
  return { config, path, db };
}
async function index(view: AppReadAccess) {
  return JSON.parse(await readFile(join(view.root, "index.json"), "utf8"));
}

it("exposes only catalog-authorized source and committed SQLite data without exposing live volumes", async () => {
  const { config, path, db } = await fixture();
  await mkdir(join(config.root, "workspaces", "app_33333333"));
  await mkdir(join(config.root, "credentials"));
  await writeFile(join(config.root, "credentials", "secret"), "private");
  const view = await createAppReadAccess(config, [snake, crm], snake.appId);
  views.push(view);
  const catalog = await index(view);
  expect(catalog.currentAppId).toBe(snake.appId);
  expect(catalog.apps.map((app: any) => app.name)).toEqual(["Snake", "CRM"]);
  expect(catalog.apps[1]).toMatchObject({
    sourcePath: "/apps/crm/source",
    databasePath: "/apps/crm/data/app.sqlite",
    databaseStatus: "available",
  });
  expect(catalog.apps[0]).toMatchObject({
    databasePath: null,
    databaseStatus: "missing",
  });
  expect(view.sources).toEqual(
    [snake, crm].map((app) => ({
      source: join(config.root, "workspaces", app.appId),
      target: `/apps/${app.slug}/source`,
    })),
  );
  const snapshot = join(view.root, "crm", "data", "app.sqlite");
  const reader = new DatabaseSync(snapshot, { readOnly: true });
  try {
    expect(
      reader.prepare("SELECT count(*) AS count FROM contacts").get()?.count,
    ).toBe(1);
    expect(() => reader.exec("DELETE FROM contacts")).toThrow();
  } finally {
    reader.close();
  }
  expect((await stat(snapshot)).mode & 0o777).toBe(0o444);
  expect(
    db.prepare("SELECT count(*) AS count FROM contacts").get()?.count,
  ).toBe(1);
  expect(await readFile(join(view.root, "index.json"), "utf8")).not.toContain(
    "Fixture contact",
  );
  expect(await readdir(join(view.root, "crm", "data"))).toEqual(["app.sqlite"]);
  expect(
    view.sources.some((mount) => mount.source.startsWith(dirname(path))),
  ).toBe(false);
});

it("atomically refreshes committed WAL records while excluding an in-progress transaction", async () => {
  const { config, db } = await fixture();
  const view = await createAppReadAccess(config, [snake, crm], snake.appId);
  views.push(view);
  db.exec("BEGIN; INSERT INTO contacts VALUES ('Uncommitted')");
  await view.refresh();
  const snapshot = join(view.root, "crm", "data", "app.sqlite");
  let reader = new DatabaseSync(snapshot, { readOnly: true });
  expect(
    reader.prepare("SELECT count(*) AS count FROM contacts").get()?.count,
  ).toBe(1);
  reader.close();
  db.exec("COMMIT");
  await Promise.all([view.refresh(), view.refresh()]);
  reader = new DatabaseSync(snapshot, { readOnly: true });
  expect(
    reader.prepare("SELECT count(*) AS count FROM contacts").get()?.count,
  ).toBe(2);
  reader.close();
  expect((await index(view)).apps[1].snapshotAt).toBeTruthy();
});

it("refreshes automatically and removes the view and timer when its session closes", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { config, db } = await fixture();
  const view = await createAppReadAccess(config, [snake, crm], snake.appId);
  db.exec("INSERT INTO contacts VALUES ('Later')");
  await vi.advanceTimersByTimeAsync(APP_DATA_REFRESH_MS);
  await view.refresh();
  const reader = new DatabaseSync(
    join(view.root, "crm", "data", "app.sqlite"),
    { readOnly: true },
  );
  expect(
    reader.prepare("SELECT count(*) AS count FROM contacts").get()?.count,
  ).toBe(2);
  reader.close();
  await view.close();
  expect(vi.getTimerCount()).toBe(0);
  expect(
    await readdir(join(config.root, "metadata", "app-read-views")),
  ).toEqual([]);
});

it("reports a failed refresh as unavailable and removes the old snapshot", async () => {
  const { config, path, db } = await fixture();
  const view = await createAppReadAccess(config, [snake, crm], snake.appId);
  views.push(view);
  db.close();
  connections.splice(connections.indexOf(db), 1);
  await rm(path);
  await writeFile(path, "not a SQLite database");
  await view.refresh();
  expect((await index(view)).apps[1]).toMatchObject({
    databasePath: null,
    databaseStatus: "unavailable",
    snapshotAt: null,
  });
  expect(await readdir(join(view.root, "crm", "data"))).toEqual([]);
});

it("rejects redirected source folders and refuses apps absent from the authorized catalog", async () => {
  const { config } = await fixture();
  await expect(createAppReadAccess(config, [crm], snake.appId)).rejects.toThrow(
    "denied",
  );
  const source = join(config.root, "workspaces", crm.appId);
  await rm(source, { recursive: true });
  await mkdir(join(config.root, "credentials"));
  await symlink(join(config.root, "credentials"), source);
  await expect(
    createAppReadAccess(config, [snake, crm], snake.appId),
  ).rejects.toThrow("Unsafe mount");
  expect(
    await readdir(join(config.root, "metadata", "app-read-views")),
  ).toEqual([]);
});

it("disambiguates duplicate names and normalizes names before constructing mount targets", async () => {
  const { config } = await fixture();
  const view = await createAppReadAccess(
    config,
    [{ ...snake, slug: undefined, name: "../../CRM" }, crm],
    snake.appId,
  );
  views.push(view);
  expect(view.sources.map((mount) => mount.target)).toEqual([
    "/apps/crm/source",
    `/apps/crm-${crm.appId}/source`,
  ]);
});
