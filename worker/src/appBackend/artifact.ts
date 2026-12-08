import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  writeFile,
  rename,
  rm,
  mkdtemp,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import * as esbuild from "esbuild";
import { BACKEND_CONTRACT_VERSION } from "./contract";
import { backendDeclaration } from "./declaration";
import { assertSafePath } from "./paths";

export function hostedDataRoot(): string {
  if (process.env.SOFTBOX_BACKEND_DATA_ROOT) return resolve(process.env.SOFTBOX_BACKEND_DATA_ROOT);
  throw new Error("Configure SOFTBOX_BACKEND_DATA_ROOT for this workspace runtime.");
}
export function artifactRoot(dataRoot: string, digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest))
    throw new Error("Invalid backend artifact digest");
  return join(dataRoot, "artifacts", digest);
}
export async function buildBackendArtifact(args: {
  appRoot: string;
  projectRoot: string;
  dataRoot: string;
  declaration: unknown;
  frontend: Uint8Array[];
}): Promise<string> {
  const declaration = backendDeclaration.parse(args.declaration);
  const entry = join(args.appRoot, declaration.entry);
  const migrations = join(args.appRoot, declaration.migrations);
  assertSafePath(entry);
  assertSafePath(migrations, true);
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    write: false,
    outfile: "backend.mjs",
    nodePaths: [join(args.projectRoot, "node_modules")],
    plugins: [
      {
        name: "no-private-inputs",
        setup(build) {
          // Hosted source is persistent while worker code lives in the selected
          // release. Resolve the starter's contract against that runtime.
          build.onResolve(
            { filter: /^\.\.\/\.\.\/\.\.\/worker\/src\/appBackend\/contract$/ },
            () => ({ path: resolve(import.meta.dirname, "contract.ts") }),
          );
          build.onLoad(
            {
              filter:
                /(?:\.(?:sqlite3?|db)(?:-wal|-shm|-journal)?|\.sbbackup|\.env(?:\..*)?)$/,
            },
            () => {
              throw new Error(
                "Database files and environment files cannot enter artifacts",
              );
            },
          );
        },
      },
    ],
  });
  const files: Record<string, string> = {
    "backend.mjs": result.outputFiles![0].text,
  };
  for (const name of (await readdir(migrations)).sort()) {
    if (!/^\d{4}_[a-z0-9_-]+\.sql$/.test(name))
      throw new Error("Invalid migration artifact");
    assertSafePath(join(migrations, name));
    files[`migrations/${name}`] = await readFile(
      join(migrations, name),
      "utf8",
    );
  }
  const frontend = args.frontend.map((bytes) =>
    createHash("sha256").update(bytes).digest("hex"),
  );
  const id = createHash("sha256")
    // Preserve the contract-1 digest format for rollback to phase 3 runtimes.
    .update(JSON.stringify({ files, frontend }))
    .digest("hex");
  const root = artifactRoot(args.dataRoot, id);
  await mkdir(join(args.dataRoot, "artifacts"), {
    recursive: true,
    mode: 0o700,
  });
  const temp = await mkdtemp(join(args.dataRoot, "artifacts", ".building-"));
  try {
    await mkdir(join(temp, "migrations"));
    for (const [name, content] of Object.entries(files))
      await writeFile(join(temp, name), content, { mode: 0o400 });
    await writeFile(
      join(temp, "checksums.json"),
      JSON.stringify({
        contractVersion: declaration.contractVersion,
        checksums: Object.fromEntries(
          Object.entries(files).map(([name, content]) => [
            name,
            createHash("sha256").update(content).digest("hex"),
          ]),
        ),
        frontend,
      }),
      { mode: 0o400 },
    );
    await rename(temp, root).catch(async (error: NodeJS.ErrnoException) => {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code ?? "")) throw error;
      await verifyArtifact(args.dataRoot, id);
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return id;
}
export async function verifyArtifact(dataRoot: string, digest: string) {
  const root = artifactRoot(dataRoot, digest);
  assertSafePath(root, true);
  assertSafePath(join(root, "checksums.json"));
  const { checksums, frontend, contractVersion } = JSON.parse(
    await readFile(join(root, "checksums.json"), "utf8"),
  );
  // Phase 3 artifacts predate explicit metadata and use contract 1.
  if ((contractVersion ?? 1) !== BACKEND_CONTRACT_VERSION)
    throw new Error(
      "Installed app backend contract is incompatible with this runtime",
    );
  const files: Record<string, string> = {};
  for (const [name, checksum] of Object.entries(checksums)) {
    if (
      name !== "backend.mjs" &&
      !/^migrations\/\d{4}_[a-z0-9_-]+\.sql$/.test(name)
    )
      throw new Error("Invalid artifact path");
    assertSafePath(join(root, name));
    files[name] = await readFile(join(root, name), "utf8");
    if (createHash("sha256").update(files[name]).digest("hex") !== checksum)
      throw new Error("Backend artifact changed");
  }
  if (
    createHash("sha256")
      .update(JSON.stringify({ files, frontend }))
      .digest("hex") !== digest ||
    JSON.stringify((await readdir(join(root, "migrations"))).sort()) !==
      JSON.stringify(
        Object.keys(files)
          .filter((n) => n.startsWith("migrations/"))
          .map((n) => n.slice(11))
          .sort(),
      )
  )
    throw new Error("Backend artifact changed");
  return {
    sourceRoot: root,
    modulePath: join(root, "backend.mjs"),
    migrationsDirectory: join(root, "migrations"),
  };
}
