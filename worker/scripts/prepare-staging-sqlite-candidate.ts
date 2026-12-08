/** Build only designated SQLite staging candidates. Never promotes or runs AI. */
import "../src/loadEnv";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { loadWorkerConfig } from "../src/config";
import { LiveAppBundler } from "../src/build";
import { R2Uploader } from "../src/r2";
import { readLiveAppFiles } from "../src/filesystem";
import { sourceOnly } from "../src/sqliteStarter";
import { hostedDataRoot, verifyArtifact } from "../src/appBackend/artifact";

if (process.env.SOFTBOX_ENVIRONMENT !== "staging")
  throw new Error("Staging only");
const scenario = process.argv[2];
if (!["additive", "failed"].includes(scenario))
  throw new Error("Select additive or failed");
const appId = "app_sqlitephase5";
const config = loadWorkerConfig();
const client = new ConvexHttpClient(config.convexUrl);
const operation = `deploy:app-update:${randomUUID()}`;
const auth = { token: process.env.SOFTBOX_MACHINE_TOKEN!, operation };
const args = { ...auth, appId };
const bundler = new LiveAppBundler(config);
const workspace = process.env.SOFTBOX_WORKSPACE_ROOT!;
if (!workspace) throw new Error("Explicit workspace required");
let temporary: string | undefined;
await client.mutation("deployment:acquire" as any, {
  ...auth,
  sandboxId: process.env.SOFTBOX_DESKTOP_SANDBOX_ID!,
});
try {
  const snapshot = await client.query("appUpdates:snapshot" as any, args);
  const active = snapshot.versions.find(
    (v: any) => v._id === snapshot.app.activeVersionId,
  );
  if (!active?.backendDigest)
    throw new Error("SQLite fixture must already be active");
  const artifact = await verifyArtifact(hostedDataRoot(), active.backendDigest);
  temporary = await mkdtemp(join(workspace, "apps/.sqlite-verification-"));
  await cp(join(workspace, "apps/sqlite-phase5"), temporary, {
    recursive: true,
    filter: sourceOnly,
  });
  await rm(join(temporary, "migrations"), { recursive: true });
  await cp(artifact.migrationsDirectory, join(temporary, "migrations"), {
    recursive: true,
  });
  await writeFile(
    join(
      temporary,
      "migrations",
      `${String(snapshot.nextVersion).padStart(4, "0")}_verification.sql`,
    ),
    scenario === "additive"
      ? `CREATE TABLE phase5_${snapshot.nextVersion} (id INTEGER PRIMARY KEY, label TEXT);\n`
      : "CREATE TABLE notes (id INTEGER PRIMARY KEY);\n",
  );
  const built = await bundler.buildVersion(
    appId,
    snapshot.nextVersion,
    temporary,
  );
  if (!built.manifest.backend) throw new Error("Missing backend artifact");
  const manifest = built.artifacts.find((a) =>
    a.key.endsWith("/manifest.json"),
  )!;
  manifest.key = `apps/${appId}/verification/${randomUUID()}/manifest.json`;
  built.manifest.stateJson = snapshot.app.currentStateJson ?? active.stateJson;
  manifest.body = Buffer.from(JSON.stringify(built.manifest));
  await new R2Uploader(config).uploadArtifacts(built.artifacts);
  const versionId = await client.mutation("appUpdates:recordCandidate" as any, {
    ...args,
    versionNumber: snapshot.nextVersion,
    backendDigest: built.manifest.backend.digest,
    manifestUrl: `${config.publicDevelopmentUrl}/${manifest.key}`,
    buildLog: built.buildLog,
    files: await readLiveAppFiles(temporary),
  });
  console.log(
    JSON.stringify({
      appId,
      scenario,
      versionId,
      previousVersionId: active._id,
      backendDigest: built.manifest.backend.digest,
      pendingPreview: true,
    }),
  );
} finally {
  await bundler.dispose();
  if (temporary) await rm(temporary, { recursive: true, force: true });
  await client.mutation("deployment:release" as any, {
    ...auth,
    healthy: true,
  });
}
