import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { build } from "esbuild";
import { mkdir, copyFile, writeFile, rm } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
const output = resolve(process.argv[2] || ".softbox/phase2/package");
const requestedVersion = process.env.SOFTBOX_RUNNER_VERSION;
if (
  requestedVersion &&
  !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(requestedVersion)
)
  throw new Error("Invalid runner version");
const pinnedDependencies = JSON.parse(
  await readFile("hosted/runner/package.json", "utf8"),
).dependencies;
const runtimeDependencies = Object.keys(pinnedDependencies);
// Explicit allowlist: no workspace, .env, git history, app source or credentials.
await mkdir(output, { recursive: true });
const entrypoints = {
  runner: "main",
  updater: "updateEntry",
  "native-harness": "nativeHarnessEntry",
  "native-hook": "nativeHookEntry",
  "opencode-terminal": "openCodeTerminalEntry",
  "opencode-plugin": "openCodePlugin",
  build: "buildEntry",
  egress: "proxyEntry",
  backend: "backendEntry",
  "backend-request": "backendRequest",
};
const dockerAllowlist = (await readFile("hosted/runner/.dockerignore", "utf8")).split(/\r?\n/);
for (const name of Object.keys(entrypoints)) {
  if (!dockerAllowlist.includes(`!${name}.mjs`))
    throw new Error(`Runner bundle ${name}.mjs is excluded from the Docker build context`);
}
for (const [name, entry] of Object.entries(entrypoints)) {
  const result = await build({
    metafile: true,
    entryPoints: [`worker/src/runner/${entry}.ts`],
    outfile: join(output, `${name}.mjs`),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    packages: "external",
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
  });
  for (const file of Object.values(result.metafile.outputs)) {
    for (const dependency of file.imports) {
      if (
        dependency.external &&
        dependency.kind === "import-statement" &&
        !dependency.path.startsWith("node:") &&
        !runtimeDependencies.some(
          (name) =>
            dependency.path === name || dependency.path.startsWith(`${name}/`),
        )
      )
        throw new Error(
          `Runner package is missing dependency ${dependency.path}`,
        );
    }
  }
}
// Only the maintained starter is release content, never arbitrary app source.
const starterFiles = [
  "index.html",
  "tsconfig.json",
  ".gitignore",
  "package.json",
  "vite.config.ts",
  "README.md",
  "server/backend.ts",
  "migrations/0001_notes.sql",
  "src/assets.d.ts",
  "src/App.tsx",
  "src/api.ts",
  "src/main.tsx",
  "src/defaultState.ts",
  "src/entry.tsx",
  "src/index.css",
  "src/adapter/shellAdapter.tsx",
  "src/assets/softbox-logo.png",
  "src/assets/desktop-icon.svg",
];
await rm(join(output, "starter"), { recursive: true, force: true });
for (const file of starterFiles) {
  const target = join(output, "starter", file);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join("starters/react-sqlite", file), target);
}
for (const file of [
  "package.json",
  "pnpm-lock.yaml",
  "Dockerfile",
  "install.py",
  ".dockerignore",
])
  await copyFile(`hosted/runner/${file}`, join(output, file));
await copyFile(
  "worker/src/appBackend/contract.ts",
  join(output, "contract.ts"),
);
const files = [
  "runner.mjs",
  "updater.mjs",
  "native-harness.mjs",
  "native-hook.mjs",
  "opencode-terminal.mjs",
  "opencode-plugin.mjs",
  "build.mjs",
  "egress.mjs",
  "backend.mjs",
  "backend-request.mjs",
  "contract.ts",
  "package.json",
  "pnpm-lock.yaml",
  "Dockerfile",
  "install.py",
  ".dockerignore",
];
// The public release trust anchor is checked in so native Vercel builds and
// GitHub runner publications package the same key without environment setup.
const committedPublicKey = await readFile(
  "hosted/runner/release-public-key.pem",
  "utf8",
);
const configuredPublicKey = process.env.SOFTBOX_RUNNER_RELEASE_PUBLIC_KEY;
if (
  configuredPublicKey &&
  configuredPublicKey.trim() !== committedPublicKey.trim()
)
  throw new Error(
    "Configured runner release public key differs from the committed key",
  );
await writeFile(join(output, "release-public-key.pem"), committedPublicKey);
files.push("release-public-key.pem");
files.push(...starterFiles.map((file) => `starter/${file}`));
await rm(join(output, "starters"), { recursive: true, force: true });
execFileSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "hosted/runner/prepareStarters.ts",
    join(output, "starters"),
  ],
  { stdio: "inherit" },
);
async function collect(directory, prefix) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = `${prefix}/${entry.name}`;
    if (entry.isDirectory())
      await collect(join(directory, entry.name), relative);
    else files.push(relative);
  }
}
await collect(join(output, "starters"), "starters");
const hashes = Object.fromEntries(
  await Promise.all(
    files.map(async (file) => [
      file,
      createHash("sha256")
        .update(await readFile(join(output, file)))
        .digest("hex"),
    ]),
  ),
);
await writeFile(
  join(output, "release.json"),
  JSON.stringify(
    {
      format: 1,
      version:
        requestedVersion ||
        `7.0.0-phase7.${createHash("sha256").update(JSON.stringify(hashes)).digest("hex").slice(0, 16)}`,
      protocol: 1,
      metadataFormat: 1,
      controllerFormat: 1,
      architecture: "linux/amd64",
      node: "24.14.0",
      pnpm: "10.17.1",
      dockerCli: "28.3.3",
      codex: pinnedDependencies["@openai/codex"],
      claudeCode: pinnedDependencies["@anthropic-ai/claude-code"],
      opencode: pinnedDependencies["opencode-ai"],
      files: hashes,
    },
    null,
    2,
  ) + "\n",
);
console.log(`Runner build context: ${output}`);
