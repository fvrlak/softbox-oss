import { afterEach, expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workerStatus } from "../../src/hosted/systemStatus";
const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
it("requires a fresh heartbeat from a live worker process", async () => {
  const directory = await mkdtemp(join(tmpdir(), "softbox-heartbeat-"));
  directories.push(directory);
  const file = join(directory, "worker.json");
  expect(await workerStatus(undefined)).toBe("unknown");
  expect(await workerStatus(file)).toBe("unavailable");
  await writeFile(file, JSON.stringify({ pid: process.pid, updatedAt: Date.now(), running: true }));
  expect(await workerStatus(file)).toBe("running");
  for (const data of [
    { pid: process.pid, updatedAt: Date.now() - 30_000, running: true },
    { pid: process.pid, updatedAt: Date.now(), running: false },
    { pid: -1, updatedAt: Date.now(), running: true },
  ]) {
    await writeFile(file, JSON.stringify(data));
    expect(await workerStatus(file)).toBe("unavailable");
  }
  await writeFile(file, "broken");
  expect(await workerStatus(file)).toBe("unavailable");
});
