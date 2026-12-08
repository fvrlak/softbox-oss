// @vitest-environment node
import { beforeAll, afterAll, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { installStarters } from "../../src/runner/starters";
import { BackendLifecycle } from "../../src/appBackend/lifecycle";
import { databasePath } from "../../src/appBackend/paths";
import type { RunnerConfig } from "../../src/runner/config";
let root: string;
let packageRoot: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "softbox-starters-"));
  packageRoot = join(root, "package");
  execFileSync(
    process.execPath,
    ["--import", "tsx", "hosted/runner/prepareStarters.ts", packageRoot],
    { cwd: resolve(import.meta.dirname, "../../.."), stdio: "pipe" },
  );
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});
it("installs real prepared backends, retries a failed registration without resetting source/data, and never resurrects deleted apps", async () => {
  const config = {
    root: join(root, "machine"),
    provider: "vps",
    format: 1,
    toolchainImage: `sha256:${"a".repeat(64)}`,
    runnerVersion: "test",
    registryHosts: [],
  } as RunnerConfig;
  const records = [
    {
      key: "tasks",
      revision: 1,
      appId: "app_aaaaaaaa",
      state: "installing" as "installing" | "installed" | "deleted",
    },
    {
      key: "mini-crm",
      revision: 1,
      appId: "app_bbbbbbbb",
      state: "installing" as "installing" | "installed" | "deleted",
    },
  ];
  const initialize = async (appId: string, digest: string) => {
    const backend = new BackendLifecycle({
      dataRoot: join(config.root, "volumes", appId, "backend"),
      artifactRoot: join(config.root, "artifacts", appId, "backend"),
      workspaceId: "machine",
      registry: {
        resolve: async () => {
          throw new Error("unused");
        },
        activate: async () => {},
      },
    });
    try {
      await backend.initialize(appId, digest);
    } finally {
      await backend.close();
    }
  };
  let fail = true;
  const seeded: string[] = [];
  const options = {
    config,
    packageRoot,
    reserve: async () => records,
    initialize,
    own: async () => {},
    seed: async (input: { appId: string }) => {
      if (fail) throw new Error("lost connection");
      records.find((r) => r.appId === input.appId)!.state = "installed";
      seeded.push(input.appId);
    },
  };
  await expect(installStarters(options)).rejects.toThrow("lost connection");
  const initial = JSON.parse(
    await readFile(
      join(config.root, "artifacts/app_aaaaaaaa/frontend/v1/manifest.json"),
      "utf8",
    ),
  );
  const artifactRoot = join(
    config.root,
    "artifacts/app_aaaaaaaa/backend/artifacts",
    initial.backend.digest,
  );
  expect((await stat(artifactRoot)).mode & 0o777).toBe(0o755);
  expect((await stat(join(artifactRoot, "backend.mjs"))).mode & 0o777).toBe(
    0o444,
  );
  const source = join(config.root, "workspaces/app_aaaaaaaa/src/App.tsx");
  await writeFile(
    source,
    (await readFile(source, "utf8")) + "\n// owner change retained\n",
  );
  const binding = {
    dataRoot: join(config.root, "volumes/app_aaaaaaaa/backend"),
    workspaceId: "machine",
    appId: "app_aaaaaaaa",
  };
  const db = new DatabaseSync(databasePath(binding));
  db.exec(
    "DELETE FROM tasks; INSERT INTO tasks(title,status) VALUES ('My own task','Done')",
  );
  db.close();
  const manifest = await readFile(
    join(config.root, "artifacts/app_aaaaaaaa/frontend/v1/manifest.json"),
    "utf8",
  );
  fail = false;
  await installStarters(options);
  expect(seeded).toEqual(["app_aaaaaaaa", "app_bbbbbbbb"]);
  expect(await readFile(source, "utf8")).toContain("owner change retained");
  const reopened = new DatabaseSync(databasePath(binding));
  expect(reopened.prepare("SELECT title FROM tasks").all()).toEqual([
    { title: "My own task" },
  ]);
  reopened.close();
  expect(
    await readFile(
      join(config.root, "artifacts/app_aaaaaaaa/frontend/v1/manifest.json"),
      "utf8",
    ),
  ).toBe(manifest);
  records[0].state = "deleted";
  await rm(join(config.root, "workspaces/app_aaaaaaaa"), { recursive: true });
  await installStarters({ ...options, packageRoot: "/does-not-exist" });
  await expect(readFile(source)).rejects.toMatchObject({ code: "ENOENT" });
  expect(seeded).toHaveLength(2);
  // A second workspace receives new storage and the original samples.
  const second = { ...config, root: join(root, "second") };
  await installStarters({
    config: second,
    packageRoot,
    own: async () => {},
    reserve: async () => [{ ...records[0], state: "installing" }],
    initialize: async (appId, digest) => {
      const backend = new BackendLifecycle({
        dataRoot: join(second.root, "volumes", appId, "backend"),
        artifactRoot: join(second.root, "artifacts", appId, "backend"),
        workspaceId: "machine",
        registry: {
          resolve: async () => {
            throw new Error("unused");
          },
          activate: async () => {},
        },
      });
      try {
        await backend.initialize(appId, digest);
      } finally {
        await backend.close();
      }
    },
    seed: async () => {},
  });
  const independent = new DatabaseSync(
    databasePath({
      ...binding,
      dataRoot: join(second.root, "volumes/app_aaaaaaaa/backend"),
    }),
  );
  expect(independent.prepare("SELECT count(*) AS n FROM tasks").get()?.n).toBe(
    3,
  );
  independent.close();
}, 30000);
