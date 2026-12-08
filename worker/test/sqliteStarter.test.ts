// @vitest-environment node
import { afterEach, expect, test } from "vitest";
import {
  mkdtemp,
  rm,
  writeFile,
  readFile,
  mkdir,
  cp,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  scaffoldSqliteStarter,
  initializeStarter,
  localBinding,
  sourceOnly,
} from "../src/sqliteStarter";
import { databasePath } from "../src/appBackend/paths";
import { discoverWrappedApps } from "../src/templates";
import { backendDeclaration } from "../src/appBackend/declaration";
const runtimeRoot = resolve(import.meta.dirname, "../..");
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function setup() {
  const workspace = await mkdtemp(resolve(tmpdir(), "sqlite-starter-"));
  roots.push(workspace);
  await symlink(
    resolve(runtimeRoot, "worker"),
    resolve(workspace, "worker"),
    "dir",
  );
  return {
    runtimeRoot,
    workspace,
    slug: "notes",
    name: "Notes",
    appId: "app_startertest01",
  };
}
test("scaffold initializes once, preserves records and custom instructions on retry, and clone gets empty storage", async () => {
  const args = await setup();
  const app = await scaffoldSqliteStarter(args);
  await initializeStarter(args.workspace, app, args.appId);
  const db = new DatabaseSync(
    databasePath(localBinding(args.workspace, args.appId)),
  );
  db.prepare("INSERT INTO notes(text) VALUES (?)").run("Keep this record");
  db.close();
  await writeFile(resolve(app, "AGENTS.md"), "Custom instructions");
  await scaffoldSqliteStarter(args);
  await initializeStarter(args.workspace, app, args.appId);
  expect(await readFile(resolve(app, "AGENTS.md"), "utf8")).toBe(
    "Custom instructions",
  );
  const reopened = new DatabaseSync(
    databasePath(localBinding(args.workspace, args.appId)),
  );
  expect(reopened.prepare("SELECT text FROM notes").get()?.text).toBe(
    "Keep this record",
  );
  reopened.close();
  const cloneId = "app_startertest02";
  const clone = await scaffoldSqliteStarter({
    ...args,
    slug: "clone",
    appId: cloneId,
  });
  await initializeStarter(args.workspace, clone, cloneId);
  const cloneDb = new DatabaseSync(
    databasePath(localBinding(args.workspace, cloneId)),
  );
  expect(cloneDb.prepare("SELECT count(*) AS n FROM notes").get()?.n).toBe(0);
  cloneDb.close();
  expect(discoverWrappedApps(args.workspace).apps).toHaveLength(2);
  expect(
    discoverWrappedApps(args.workspace).apps[0].backend?.contractVersion,
  ).toBe(1);
  await expect(
    scaffoldSqliteStarter({ ...args, appId: cloneId }),
  ).rejects.toThrow();
}, 20000);
test("failed migration leaves a recoverable creation and retains existing records", async () => {
  const args = await setup();
  const app = await scaffoldSqliteStarter(args);
  await initializeStarter(args.workspace, app, args.appId);
  await writeFile(resolve(app, "migrations/002_bad.sql"), "INVALID SQL;");
  await expect(
    initializeStarter(args.workspace, app, args.appId),
  ).rejects.toThrow();
  await scaffoldSqliteStarter(args);
  await rm(resolve(app, "migrations/002_bad.sql"));
  await initializeStarter(args.workspace, app, args.appId);
}, 20000);
test("source cloning excludes records, journals, secrets and symlinks", async () => {
  const args = await setup();
  const source = resolve(args.workspace, "source");
  const target = resolve(args.workspace, "copy");
  await mkdir(resolve(source, "data"), { recursive: true });
  for (const name of [
    "app.sqlite",
    "app.sqlite-wal",
    "app.db-shm",
    ".env.local",
    "source.ts",
  ])
    await writeFile(resolve(source, name), "sample");
  await symlink(resolve(source, "source.ts"), resolve(source, "alias.ts"));
  await cp(source, target, { recursive: true, filter: sourceOnly });
  expect(await readFile(resolve(target, "source.ts"), "utf8")).toBe("sample");
  for (const name of [
    "app.sqlite",
    "app.sqlite-wal",
    "app.db-shm",
    ".env.local",
    "alias.ts",
  ])
    await expect(readFile(resolve(target, name))).rejects.toThrow();
});
test("backend registration rejects unsupported contracts and unsafe paths", () => {
  for (const value of [
    {
      contractVersion: 2,
      entry: "server/backend.ts",
      migrations: "migrations",
    },
    { contractVersion: 1, entry: "../secret.ts", migrations: "migrations" },
  ])
    expect(backendDeclaration.safeParse(value).success).toBe(false);
});

test("frontend-only wrapping preserves custom guidance and produces a browser lifecycle module", async () => {
  const args = await setup();
  const app = resolve(args.workspace, "apps/frontend");
  await mkdir(resolve(app, "src"), { recursive: true });
  await writeFile(
    resolve(app, "package.json"),
    JSON.stringify({ dependencies: { react: "19.2.4" } }),
  );
  await writeFile(resolve(app, "src/main.tsx"), 'import App from "./App";');
  await writeFile(
    resolve(app, "src/App.tsx"),
    "export default function App() { return <p>Frontend only</p>; }",
  );
  await writeFile(resolve(app, "AGENTS.md"), "Keep custom guidance");
  const { execFileSync } = await import("node:child_process");
  execFileSync(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      resolve(runtimeRoot, "scripts/wrap-app.ts"),
      "--path",
      "apps/frontend",
      "--force",
    ],
    {
      cwd: args.workspace,
      env: { ...process.env, SOFTBOX_WORKSPACE_ROOT: args.workspace },
    },
  );
  expect(await readFile(resolve(app, "AGENTS.md"), "utf8")).toBe(
    "Keep custom guidance",
  );
  expect(discoverWrappedApps(args.workspace).apps[0].backend).toBeUndefined();
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [resolve(app, "src/entry.tsx")],
    bundle: true,
    write: false,
    format: "esm",
    jsx: "automatic",
    nodePaths: [resolve(runtimeRoot, "node_modules")],
  });
  expect(result.outputFiles[0].text).toContain("reportHealthy");
  expect(result.outputFiles[0].text).toContain("unmount");
});

test("starter hosted bundle includes the logo and references its published artifact URL", async () => {
  const { LiveAppBundler } = await import("../src/build");
  const bundler = new LiveAppBundler({
    projectRoot: runtimeRoot,
    publicDevelopmentUrl: "/artifacts",
  } as import("../src/config").WorkerConfig);
  try {
    const result = await bundler.buildVersion(
      "app_startertest01",
      1,
      resolve(runtimeRoot, "starters/react-sqlite"),
    );
    const logo = result.artifacts.find(
      (file) => file.contentType === "image/png",
    );
    expect(logo).toBeDefined();
    expect(Buffer.from(logo!.body)).toEqual(
      await readFile(
        resolve(
          runtimeRoot,
          "starters/react-sqlite/src/assets/softbox-logo.png",
        ),
      ),
    );
    const javascript = result.artifacts
      .filter((file) => file.key.endsWith(".js"))
      .map((file) => Buffer.from(file.body).toString("utf8"))
      .join("\n");
    expect(javascript).toContain(`/artifacts/${logo!.key}`);
  } finally {
    await bundler.dispose();
  }
}, 15000); // Builds a real hosted bundle; five seconds is insufficient on slower hosts.

test("backend builds require configured hosted storage", async () => {
  const args = await setup();
  const app = await scaffoldSqliteStarter(args);
  const { LiveAppBundler } = await import("../src/build");
  const bundler = new LiveAppBundler({
    projectRoot: runtimeRoot,
    publicDevelopmentUrl: "/artifacts",
  } as import("../src/config").WorkerConfig);
  await expect(bundler.buildVersion(args.appId, 1, app)).rejects.toThrow(
    "SOFTBOX_BACKEND_DATA_ROOT",
  );
  await bundler.dispose();
});

test("hosted CLI creation preserves source for retry without announcing readiness or creating local data", async () => {
  const args = await setup();
  const { spawnSync } = await import("node:child_process");
  const invoke = () =>
    spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        resolve(runtimeRoot, "scripts/new-app.ts"),
        args.slug,
      ],
      {
        cwd: runtimeRoot,
        env: {
          ...process.env,
          SOFTBOX_LOCAL_DEV: "1",
          SOFTBOX_ENVIRONMENT: "staging",
          SOFTBOX_WORKSPACE_ROOT: args.workspace,
        },
        encoding: "utf8",
      },
    );
  const first = invoke();
  expect(first.status).toBe(1);
  expect(first.stderr).toContain("SOFTBOX_BACKEND_DATA_ROOT");
  const config = await readFile(
    resolve(args.workspace, "apps/notes/softbox.config.json"),
    "utf8",
  );
  const second = invoke();
  expect(second.status).toBe(1);
  expect(second.stderr).toContain("SOFTBOX_BACKEND_DATA_ROOT");
  expect(
    await readFile(
      resolve(args.workspace, "apps/notes/softbox.config.json"),
      "utf8",
    ),
  ).toBe(config);
  expect(first.stdout + second.stdout).not.toContain("ready locally");
  await expect(
    readFile(resolve(args.workspace, ".softbox/sqlite-development")),
  ).rejects.toThrow();
}, 20000);

test("hosted starter backend builds with runtime separate from persistent app source", async () => {
  const { buildBackendArtifact, verifyArtifact } =
    await import("../src/appBackend/artifact");
  const args = await setup();
  await rm(resolve(args.workspace, "worker"));
  const appRoot = await scaffoldSqliteStarter(args);
  const config = JSON.parse(
    await readFile(resolve(appRoot, "softbox.config.json"), "utf8"),
  );
  const dataRoot = resolve(args.workspace, "private-data");
  const digest = await buildBackendArtifact({
    appRoot,
    projectRoot: runtimeRoot,
    dataRoot,
    declaration: config.backend,
    frontend: [Buffer.from("frontend")],
  });
  const artifact = await verifyArtifact(dataRoot, digest);
  expect(await readFile(artifact.modulePath, "utf8")).toContain(
    "Expected only a note text",
  );
  expect(
    await readFile(
      resolve(artifact.migrationsDirectory, "0001_notes.sql"),
      "utf8",
    ),
  ).toContain("notes");
});
