import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

export const appAgentsFileName = "AGENTS.md";
const screenshotScriptPath = "scripts/ui-screenshot.mjs";

function normalizeRelativePath(projectRoot: string, absolutePath: string): string {
  return relative(projectRoot, absolutePath).replaceAll("\\", "/") || absolutePath;
}

export function buildAppAgentsSource(args: {
  appName: string;
  relativeAppRoot: string;
}): string {
  return `# ${args.appName} Agent Guide

Read this file before editing the app.

Also read the repo root AGENTS.md for overall Softbox rules.

App root:

- ${args.relativeAppRoot}

Main editing targets:

- src/App.tsx or src/app.tsx for UI and behavior
- src/index.css and src/App.css for styling
- src/defaultState.ts for seeded runtime state

SQLite apps (when softbox.config.json declares backend):

- Edit server/backend.ts for validated operations and migrations/ for ordered SQL files.
- Run pnpm dev inside the app for the standalone frontend and backend; run pnpm build to check the frontend.
- Call the typed src/api.ts client; never expose SQL or database paths to browser input.
- The notes example validates text and uses INSERT INTO notes (text) VALUES (?) with bound parameters. Add a new migration for a new table, then add validated GET/POST operations following that example.
- Records live outside source under .softbox/sqlite-development/workspaces/<workspace-id>/apps/<stable-app-id>/live/app.sqlite locally. Hosted native Codex can discover your apps and read their source and SQLite snapshots through /apps/index.json. Use node:sqlite with readOnly: true for user-requested record inspection; keep records out of generated source and artifacts.
- Business records belong in SQLite. publishState is for lightweight JSON UI state only.
- Add migrations; never rewrite an applied migration, delete data or reinitialize a database to fix a mismatch.
- Hosted mount receives ctx.api.request for the selected version. Keep GET /api/health returning { connected: true } only after querying the database. Report healthy only after successful queries.
- Preview APIs use a separate SQLite snapshot. Automatic promotion allows additive schema changes and append-only INSERT migrations for new records. Never use REPLACE, upserts that update rows, UPDATE or DELETE in automatic migrations. Existing records remain protected, including against indirect writes through triggers. The runtime validates current live data before switching versions, and migration-ledger checks prevent inserts from repeating on restart.
- Candidate work must use candidate storage; no direct live database edits, manual promotion or deployment from generation jobs.
- Source rollback does not roll back records. Never copy databases, journals, backups or credentials into source/artifacts.
- Local storage is not off-machine backup. Keep the standalone entry and thin wrapper when replacing the welcome screen.

Softbox runtime bridge:

- src/entry.tsx
- src/adapter/runtime.tsx
- src/adapter/shellAdapter.tsx

Rules:

- Keep this app runnable as a normal React + Vite app.
- Keep the Softbox wrapper thin.
- Prefer app-local changes over shell changes.
- Do not change softbox.config.json unless template/runtime wiring or the desktop icon path really changed.
- Keep the desktop icon in src/assets/ and register its path in the icon field of softbox.config.json. Use a distinctive symbol readable at 72px, without initials or text. Softbox publishes icon changes when the app version is activated.
- Never run git commit, git push, open PRs, or publish from a Softbox worker/pipeline run.
- Leave changes as working tree edits only. Softbox captures file diffs and build artifacts; Git history is not part of the runtime flow.
- If you touch the wrapper, make sure mount/unmount still work and reportHealthy is still called.
`;
}

async function ensureDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

async function ensureScreenshotPackageScript(args: {
  projectRoot: string;
  appRoot: string;
}): Promise<boolean> {
  const packageJsonPath = resolve(args.appRoot, "package.json");
  if (!existsSync(packageJsonPath)) {
    return false;
  }

  const packageJson = JSON.parse(
    await readFile(packageJsonPath, "utf8"),
  ) as Record<string, unknown>;
  const scripts =
    typeof packageJson.scripts === "object" && packageJson.scripts
      ? { ...(packageJson.scripts as Record<string, string>) }
      : {};
  const scriptPath = normalizeRelativePath(
    args.appRoot,
    resolve(args.projectRoot, screenshotScriptPath),
  );
  const nextScript = `node ${scriptPath}`;
  const installBrowserScript = "pnpm --dir ../.. exec playwright install --with-deps chromium";
  let changed = false;

  if (scripts["ui:screenshot"] !== nextScript) {
    scripts["ui:screenshot"] = nextScript;
    changed = true;
  }
  if (scripts["ui:install-browser"] !== installBrowserScript) {
    scripts["ui:install-browser"] = installBrowserScript;
    changed = true;
  }
  if (!changed) {
    return false;
  }
  packageJson.scripts = scripts;
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
  return true;
}

export async function ensureAppTooling(args: {
  projectRoot: string;
  appRoot: string;
  appName: string;
  force?: boolean;
}): Promise<{
  agentsFilePath: string;
  relativeAgentsFilePath: string;
  wroteAgentsFile: boolean;
  createdWorkspace: boolean;
  updatedPackageScript: boolean;
}> {
  const agentsFile = await ensureAppAgentsFile(args);
  const softboxRoot = resolve(args.appRoot, ".softbox");
  const screenshotsRoot = resolve(softboxRoot, "screenshots");
  const reportsRoot = resolve(softboxRoot, "reports");
  const createdWorkspace =
    !existsSync(softboxRoot) || !existsSync(screenshotsRoot) || !existsSync(reportsRoot);
  await ensureDirectory(screenshotsRoot);
  await ensureDirectory(reportsRoot);
  const updatedPackageScript = await ensureScreenshotPackageScript({
    projectRoot: args.projectRoot,
    appRoot: args.appRoot,
  });

  return {
    agentsFilePath: agentsFile.filePath,
    relativeAgentsFilePath: agentsFile.relativeFilePath,
    wroteAgentsFile: agentsFile.wroteFile,
    createdWorkspace,
    updatedPackageScript,
  };
}

export async function ensureAppAgentsFile(args: {
  projectRoot: string;
  appRoot: string;
  appName: string;
  force?: boolean;
}): Promise<{
  filePath: string;
  relativeFilePath: string;
  wroteFile: boolean;
}> {
  const filePath = resolve(args.appRoot, appAgentsFileName);
  const relativeFilePath = normalizeRelativePath(args.projectRoot, filePath);
  const shouldWrite = args.force || !existsSync(filePath);

  if (shouldWrite) {
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(
      filePath,
      buildAppAgentsSource({
        appName: args.appName,
        relativeAppRoot: normalizeRelativePath(args.projectRoot, args.appRoot),
      }),
      "utf8",
    );
  }

  return {
    filePath,
    relativeFilePath,
    wroteFile: shouldWrite,
  };
}
