import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createFixture, snapshotFixture, compareSnapshots } from "./preservation.mjs";

test("real Vite/SQLite fixture detects changes across every preservation category", async () => {
  const parent = await mkdtemp(join(tmpdir(), "softbox-preservation-test-"));
  const root = join(parent, "fixture");
  try {
    const before = await createFixture(root);
    assert.deepEqual(compareSnapshots(before, await snapshotFixture(root)), []);
    await assert.rejects(createFixture(root), { code: "EEXIST" });
    for (const path of ["apps/app_fixture/src/main.js", "apps/app_fixture/vendor/fixture-dependency/index.js",
      "apps/app_fixture/pnpm-lock.yaml", "apps/app_fixture/softbox.config.json", "active-version.json",
      "services/external-service.json", "artifacts/app_fixture/v1/index.html"]) {
      const original = await readFile(join(root, path));
      await writeFile(join(root, path), "changed");
      assert.ok(compareSnapshots(before, await snapshotFixture(root)).includes(path), path);
      await writeFile(join(root, path), original);
    }
    const db = new DatabaseSync(join(root, "data/app.sqlite"));
    db.exec("UPDATE notes SET body='changed business data'");
    db.close();
    assert.ok(compareSnapshots(before, await snapshotFixture(root)).includes("SQLite logical rows"));
    await symlink(parent, join(root, "outside"));
    await assert.rejects(snapshotFixture(root), /External fixture symlink/);
  } finally { await rm(parent, { recursive: true, force: true }); }
});
