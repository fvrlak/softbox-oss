import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LiveAppBundler } from "../../worker/src/build";
import type { WorkerConfig } from "../../worker/src/config";
import { starterCatalog } from "../../worker/src/shared/starters";
const output = resolve(process.argv[2]);
const projectRoot = resolve(import.meta.dirname, "../..");
const sourceFiles = [
  "AGENTS.md",
  "README.md",
  "package.json",
  "tsconfig.json",
  "vite.config.ts",
  "dev.ts",
  "index.html",
  ".gitignore",
  "softbox.config.json",
  "src/App.tsx",
  "src/api.ts",
  "src/main.tsx",
  "src/entry.tsx",
  "src/defaultState.ts",
  "src/assets.d.ts",
  "src/index.css",
  "src/adapter/shellAdapter.tsx",
  "src/assets/desktop-icon.svg",
  "server/backend.ts",
  "server/contract.ts",
];
for (const starter of starterCatalog) {
  const root = join(output, starter.key, String(starter.revision));
  await rm(root, { recursive: true, force: true });
  const source = join(root, "source");
  const templateRoot = join(projectRoot, "starters", starter.key);
  const files = [
    ...sourceFiles,
    ...(await readdir(join(templateRoot, "migrations"))).map(
      (n) => `migrations/${n}`,
    ),
  ];
  for (const file of files) {
    const target = join(source, file);
    await mkdir(join(target, ".."), { recursive: true });
    await cp(join(templateRoot, file), target);
  }
  process.env.SOFTBOX_BACKEND_DATA_ROOT = join(root, "backend");
  process.env.SOFTBOX_BUILD_SCRATCH = join(root, "scratch");
  const bundler = new LiveAppBundler({
    projectRoot,
    publicDevelopmentUrl: "/artifacts",
  } as WorkerConfig);
  try {
    const result = await bundler.buildVersion(
      `starter-${starter.key}`,
      1,
      source,
    );
    // Prepared bytes must be app-independent. Keep assets app-local; URL imports
    // would require rebuilding for every identity and are rejected here.
    for (const artifact of result.artifacts.filter(
      (a) => !a.key.endsWith("/manifest.json"),
    ))
      if (
        Buffer.from(artifact.body).includes(
          Buffer.from(`/apps/starter-${starter.key}/`),
        )
      )
        throw new Error("Starter build contains an identity-bound asset URL");
    await writeFile(
      join(root, "build.json"),
      JSON.stringify({
        ...result,
        artifacts: result.artifacts.map((a) => ({
          ...a,
          body: Buffer.from(a.body).toString("base64"),
        })),
      }),
    );
  } finally {
    await bundler.dispose();
  }
  await rm(join(root, "scratch"), { recursive: true, force: true });
}
