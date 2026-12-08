import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { verifyArtifact } from "./artifact";
import { assertBackendRuntime } from "./database";
import { assertSafePath } from "./paths";

// Inspect immutable metadata only: never import app code or run migrations.
// Check all retained versions, including rollback and pending-promotion targets.
export async function checkInstalledBackends(dataRoot: string) {
  assertBackendRuntime();
  const directory = join(dataRoot, "artifacts");
  assertSafePath(directory, true);
  const entries = await readdir(directory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  for (const digest of entries) {
    if (digest.startsWith(".building-")) continue;
    await verifyArtifact(dataRoot, digest);
  }
}
