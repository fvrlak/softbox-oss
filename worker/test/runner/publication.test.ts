// @vitest-environment node
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { publishLocalCandidate } from "../../src/runner/build";
import type { RunnerConfig } from "../../src/runner/config";
import type { BuildVersionResult } from "../../src/build";

it("publishes complete immutable artifacts and makes duplicate publication safe", async () => {
  const root = await mkdtemp(join(tmpdir(), "softbox-publication-"));
  const config = { root } as RunnerConfig;
  const result = {
    manifest: {
      version: 2,
      appId: "app_test",
      entryUrl: "/artifacts/apps/app_test/shared/entry.js",
      cssUrls: [],
      chunkBaseUrl: "/artifacts/apps/app_test/shared/",
      createdAt: 1,
      stateSchemaVersion: 1,
      stateJson: "{}",
    },
    buildLog: "",
    stateJson: "{}",
    artifacts: [
      {
        key: "apps/app_test/shared/entry.js",
        body: Buffer.from("original"),
        contentType: "text/javascript",
      },
    ],
  } as BuildVersionResult;
  try {
    await Promise.all([
      publishLocalCandidate(config, "app_test", result),
      publishLocalCandidate(config, "app_test", result),
    ]);
    const directory = join(root, "artifacts/app_test/frontend/shared");
    expect(await readFile(join(directory, "entry.js"), "utf8")).toBe(
      "original",
    );
    expect(await readdir(directory)).toEqual(["entry.js"]);
    await expect(
      publishLocalCandidate(config, "app_test", {
        ...result,
        artifacts: [
          { ...result.artifacts[0], body: Buffer.from("replacement") },
        ],
      }),
    ).rejects.toThrow("immutable");
    expect(await readFile(join(directory, "entry.js"), "utf8")).toBe(
      "original",
    );
    expect(await readdir(directory)).toEqual(["entry.js"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
