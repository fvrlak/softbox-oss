import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LiveAppBundler } from "../build";
import { ensureAppDependencies } from "../appDependencies";
import type { WorkerConfig } from "../config";

const [operation, appId, version, publicDevelopmentUrl] = process.argv.slice(2);
if (operation === "install") {
  console.log(
    JSON.stringify(
      await ensureAppDependencies({
        projectRoot: "/opt/softbox",
        appRoot: "/workspace",
      }),
    ),
  );
} else if (operation === "build") {
  process.env.SOFTBOX_BUILD_SCRATCH = "/tmp/state";
  process.env.SOFTBOX_BACKEND_DATA_ROOT = "/output/backend";
  const bundler = new LiveAppBundler({
    projectRoot: "/opt/softbox",
    publicDevelopmentUrl,
  } as WorkerConfig);
  try {
    const result = await bundler.buildVersion(
      appId,
      Number(version),
      "/workspace",
    );
    const backendFiles: Record<string, string> = {};
    if (result.manifest.backend) {
      const root = join(
        "/output/backend/artifacts",
        result.manifest.backend.digest,
      );
      for (const name of [
        "backend.mjs",
        "checksums.json",
        ...(await readdir(join(root, "migrations"))).map(
          (n) => `migrations/${n}`,
        ),
      ])
        backendFiles[name] = await readFile(join(root, name), "utf8");
    }
    await writeFile(
      "/output/result.json",
      JSON.stringify({
        ...result,
        backendFiles,
        artifacts: result.artifacts.map((a) => ({
          ...a,
          body: Buffer.from(a.body).toString("base64"),
        })),
      }),
    );
  } finally {
    await bundler.dispose();
  }
} else throw new Error("Unsupported build operation");
