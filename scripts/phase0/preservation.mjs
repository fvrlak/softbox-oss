import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const marker = "softbox-phase0-preservation-v1";
const within = (root, path) => {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};

// Only creates a fresh fixture root. Never installs or rebuilds an existing app.
export async function createFixture(directory) {
  const root = resolve(directory);
  await mkdir(root, { mode: 0o700 });
  await writeFile(join(root, ".fixture"), marker);
  const app = join(root, "apps", "app_fixture");
  await cp(join(repository, "fixtures/runner-preservation"), app, { recursive: true });
  execFileSync("pnpm", ["install", "--ignore-scripts", "--lockfile-only"], {
    cwd: app, stdio: "pipe", timeout: 60_000,
  });
  await mkdir(join(app, "node_modules"));
  await symlink("../vendor/fixture-dependency", join(app, "node_modules/fixture-dependency"));
  await writeFile(join(app, "softbox.config.json"), JSON.stringify({
    appId: "app_fixture", database: "sqlite", preservationFixture: true,
  }));
  const bundle = join(root, "artifacts", "app_fixture", "v1");
  execFileSync(process.execPath, [join(repository, "node_modules/vite/bin/vite.js"), "build", app, "--outDir", bundle], {
    cwd: root, stdio: "pipe", timeout: 60_000,
  });
  await mkdir(join(root, "data"));
  const db = new DatabaseSync(join(root, "data", "app.sqlite"));
  try {
    db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    db.prepare("INSERT INTO notes VALUES (?, ?)").run(1, marker);
  } finally { db.close(); }
  await mkdir(join(root, "services"));
  await writeFile(join(root, "services", "external-service.json"), JSON.stringify({
    note: "Configuration sentinel only; not a running external database", database: "user-selected",
  }));
  await writeFile(join(root, "active-version.json"), JSON.stringify({ appId: "app_fixture", version: "v1" }));
  return snapshotFixture(root);
}

// Pause writers and checkpoint/close SQLite before calling. Hash every file,
// including installed dependencies and dotfiles; do not follow external links.
export async function snapshotFixture(directory) {
  const root = await realpath(directory);
  if (await readFile(join(root, ".fixture"), "utf8") !== marker) throw new Error("Not a Phase 0 fixture");
  const entries = {};
  async function walk(path) {
    const stat = await lstat(path);
    const key = relative(root, path).split(sep).join("/");
    if (stat.isSymbolicLink()) {
      const { readlink } = await import("node:fs/promises");
      const target = await readlink(path);
      if (!within(root, await realpath(path))) throw new Error(`External fixture symlink: ${key}`);
      entries[key] = { type: "symlink", target };
    } else if (stat.isDirectory()) {
      entries[key] = { type: "directory", mode: stat.mode & 0o777 };
      for (const name of (await readdir(path)).sort()) await walk(join(path, name));
    } else if (stat.isFile()) {
      entries[key] = { type: "file", mode: stat.mode & 0o777, bytes: stat.size,
        sha256: createHash("sha256").update(await readFile(path)).digest("hex") };
    } else throw new Error(`Unsupported fixture entry: ${key}`);
  }
  await walk(root);
  const db = new DatabaseSync(join(root, "data/app.sqlite"), { readOnly: true });
  let rows;
  try { rows = db.prepare("SELECT id, body FROM notes ORDER BY id").all(); }
  finally { db.close(); }
  return { format: 1, entries, rows };
}

export function compareSnapshots(before, after) {
  if (before.format !== 1 || after.format !== 1 || !before.entries || !after.entries)
    throw new Error("Invalid preservation snapshot");
  const changes = [...new Set([...Object.keys(before.entries), ...Object.keys(after.entries)])]
    .sort().filter(path => JSON.stringify(before.entries[path]) !== JSON.stringify(after.entries[path]));
  if (JSON.stringify(before.rows) !== JSON.stringify(after.rows)) changes.push("SQLite logical rows");
  return changes;
}

async function main() {
  const [action, directory, evidence, ...extra] = process.argv.slice(2).filter(arg => arg !== "--");
  if (!["create", "snapshot", "verify"].includes(action) || !directory || !evidence || extra.length)
    throw new Error("Usage: pnpm phase0:fixture -- create|snapshot|verify <fixture-root> <evidence.json>");
  // Evidence stays outside measured storage and is never overwritten.
  const root = resolve(directory);
  const evidenceParent = await realpath(dirname(resolve(evidence)));
  const actualRoot = await realpath(root).catch(error => {
    if (action === "create" && error.code === "ENOENT") return root;
    throw error;
  });
  if (within(actualRoot, join(evidenceParent, "placeholder"))) throw new Error("Evidence must be outside the fixture");
  const snapshot = action === "create" ? await createFixture(root) : await snapshotFixture(root);
  if (action === "verify") {
    const changes = compareSnapshots(JSON.parse(await readFile(evidence, "utf8")), snapshot);
    if (changes.length) throw new Error(`Preservation failed: ${changes.join(", ")}`);
    console.log("Preserved: source, dependencies, bundles, configuration, active version, service configuration and SQLite rows.");
  } else {
    await writeFile(evidence, JSON.stringify(snapshot, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log(`Preservation evidence written to ${evidence}`);
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
