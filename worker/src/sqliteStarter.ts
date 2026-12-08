import { cp, mkdir, readFile, writeFile, lstat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { createHash } from "node:crypto";
import { isValidOpaqueAppId, isValidAppSlug } from "./appIdentity";
import { discoverWrappedApps } from "./templates";
import { ensureAppTooling } from "./appAgents";
import { backendDeclaration, starterBackend } from "./appBackend/declaration";
import { startBackend } from "./appBackend/runner";
import { assertSeparateDataRoot } from "./appBackend/paths";

export async function sourceOnly(path: string): Promise<boolean> {
  const name = basename(path);
  return (
    ![
      "node_modules",
      "dist",
      ".git",
      ".softbox",
      ".softbox-starter.json",
      "data",
      "backups",
      "previews",
    ].includes(name) &&
    !/\.(?:sqlite|sqlite3|db|sbbackup)(?:-wal|-shm|-journal)?$|^\.env(?:\.|$)/i.test(
      name,
    ) &&
    !(await lstat(path)).isSymbolicLink()
  );
}
export function localBinding(workspace: string, appId: string) {
  if (
    Boolean(process.env.SOFTBOX_BACKEND_DATA_ROOT) ||
    process.env.SOFTBOX_ENVIRONMENT
  )
    throw new Error(
      "Standalone SQLite development cannot run in a hosted environment.",
    );
  const dataRoot = resolve(workspace, ".softbox/sqlite-development");
  assertSeparateDataRoot(dataRoot, [
    resolve(workspace, "apps"),
    resolve(workspace, "releases"),
  ]);
  return {
    dataRoot,
    appId,
    workspaceId: `local-${createHash("sha256").update(resolve(workspace)).digest("hex").slice(0, 24)}`,
  };
}
export async function initializeStarter(
  workspace: string,
  appRoot: string,
  appId: string,
) {
  const config = JSON.parse(
    await readFile(resolve(appRoot, "softbox.config.json"), "utf8"),
  );
  if (config.appId !== appId)
    throw new Error("Starter app ID differs from its creation identity");
  const declaration = backendDeclaration.parse(config.backend);
  const backend = await startBackend({
    binding: localBinding(workspace, appId),
    sourceRoot: appRoot,
    modulePath: resolve(appRoot, declaration.entry),
    migrationsDirectory: resolve(appRoot, declaration.migrations),
    initialize: true,
  });
  try {
    const response = await fetch(`${backend.url}/api/health`, {
      headers: { authorization: `Bearer ${backend.token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (
      !response.ok ||
      !((await response.json()) as { connected: boolean }).connected
    )
      throw new Error("Starter database health check failed");
  } finally {
    await backend.close();
  }
}
export async function scaffoldSqliteStarter(args: {
  runtimeRoot: string;
  workspace: string;
  slug: string;
  name: string;
  appId: string;
}) {
  if (!isValidOpaqueAppId(args.appId) || !isValidAppSlug(args.slug))
    throw new Error("Invalid app identity");
  const target = resolve(args.workspace, "apps", args.slug);
  if (
    discoverWrappedApps(args.workspace).apps.some(
      (app) => app.root !== target && app.appId === args.appId,
    )
  )
    throw new Error("App ID already belongs to another app");
  const marker = resolve(target, ".softbox-starter.json");
  if (existsSync(target)) {
    const previous = JSON.parse(
      await readFile(marker, "utf8").catch(() => {
        throw new Error("Existing app is not a recoverable starter creation");
      }),
    );
    if (previous.appId !== args.appId)
      throw new Error("Retry requires the original stable app ID");
  } else {
    await mkdir(target, { recursive: true });
    await writeFile(marker, JSON.stringify({ appId: args.appId }));
  }
  // Never overwrite edits or custom instructions on a retry. Never copy records.
  await cp(resolve(args.runtimeRoot, "starters/react-sqlite"), target, {
    recursive: true,
    force: false,
    filter: sourceOnly,
  });
  const configPath = resolve(target, "softbox.config.json");
  if (!existsSync(configPath))
    await writeFile(
      configPath,
      JSON.stringify(
        {
          appId: args.appId,
          slug: args.slug,
          name: args.name,
          runtime: "react-vite",
          icon: "src/assets/desktop-icon.svg",
          backend: starterBackend,
        },
        null,
        2,
      ) + "\n",
    );
  const packagePath = resolve(target, "package.json");
  const pkg = JSON.parse(await readFile(packagePath, "utf8"));
  if (pkg.name === "softbox-starter") {
    pkg.name = args.slug;
    pkg.scripts.dev = `pnpm --dir ../.. exec tsx worker/scripts/devSqliteApp.ts --app-root apps/${args.slug}`;
    pkg.scripts.build = `pnpm --dir ../.. exec vite build --config apps/${args.slug}/vite.config.ts`;
    await writeFile(packagePath, JSON.stringify(pkg, null, 2) + "\n");
  }
  await ensureAppTooling({
    projectRoot: args.runtimeRoot,
    appRoot: target,
    appName: args.name,
  });
  return target;
}
