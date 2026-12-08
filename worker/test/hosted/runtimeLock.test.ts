import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type { Server } from "node:net";
import { acquireRuntimeLock } from "../../src/hosted/runtimeLock";
const locks: Server[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    }
  for (const lock of locks.splice(0))
    if (lock.listening)
      await new Promise<void>((resolve) => lock.close(() => resolve()));
});
it("atomically prevents concurrent runtimes", async () => {
  const name = `softbox-test-${randomUUID()}`;
  locks.push(await acquireRuntimeLock(name));
  await expect(acquireRuntimeLock(name)).rejects.toThrow(
    "already starting or running",
  );
});
it("can start again after a normal shutdown", async () => {
  const name = `softbox-test-${randomUUID()}`;
  const first = await acquireRuntimeLock(name);
  await new Promise<void>((resolve) => first.close(() => resolve()));
  locks.push(await acquireRuntimeLock(name));
});
it("releases ownership after a process is killed without cleanup", async () => {
  const name = `softbox-test-${randomUUID()}`;
  const module = pathToFileURL(
    resolve("worker/src/hosted/runtimeLock.ts"),
  ).href;
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import { acquireRuntimeLock } from ${JSON.stringify(module)}; await acquireRuntimeLock(process.argv[1]); process.send('locked');`,
      name,
    ],
    { stdio: ["ignore", "ignore", "pipe", "ipc"] },
  );
  children.push(child);
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  await Promise.race([
    once(child, "message"),
    once(child, "exit").then(() => {
      throw new Error(`Lock helper exited: ${stderr}`);
    }),
  ]);
  await expect(acquireRuntimeLock(name)).rejects.toThrow(
    "already starting or running",
  );
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  locks.push(await acquireRuntimeLock(name));
});
