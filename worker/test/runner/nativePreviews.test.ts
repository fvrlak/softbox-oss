// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, link, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { captureSource, capturedWorkspace, prepareCapturedBuild, executionWorkspace, sourceDigest } from "../../src/runner/capturedSource";
import { NativePreviews } from "../../src/runner/nativePreviews";
import { privateJson } from "../../src/harnesses/store";
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs, chown: vi.fn(async () => {}),
    open: async (...args: Parameters<typeof fs.open>) => {
      const file = await fs.open(...args);
      file.chown = vi.fn(async () => {});
      return file;
    },
  };
});
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "native-preview-")); roots.push(root);
  const config = { format: 1 as const, provider: "daytona" as const, root, toolchainImage: `sha256:${"a".repeat(64)}`, runnerVersion: "test", registryHosts: [] };
  const live = join(root, "workspaces", "app"); await mkdir(join(live, "src"), { recursive: true });
  await writeFile(join(live, "src/App.tsx"), "first source");
  return { config, live };
}
const turn = () => ({ session_id: randomUUID(), turn_id: "turn-1", hook_event_name: "Stop" as const, cwd: "/workspace" as const, model: "native-selected-model", last_assistant_message: "Edited app" });
it("opens native previews and captures only app source when pnpm creates a large local store", async () => {
  const { config, live } = await fixture();
  const before = await sourceDigest(live);
  const cache = join(live, ".pnpm-store/v10/files");
  await mkdir(cache, { recursive: true });
  const packageFile = join(cache, "package-cache");
  await writeFile(packageFile, "");
  await truncate(packageFile, 512 * 1024 * 1024);
  await symlink("/outside-not-source", join(cache, "not-source"));
  expect(await sourceDigest(live)).toBe(before);
  await expect(new NativePreviews(config, vi.fn()).prepare("app", 1)).resolves.toBeUndefined();
  const capture = await captureSource(config, "app");
  expect(await readdir(capture.root)).toEqual(["src"]);
  expect(await readFile(join(capture.root, "src/App.tsx"), "utf8")).toBe("first source");
});
it("retains the capture size limit for actual app source", async () => {
  const { config, live } = await fixture();
  const file = join(live, "oversized-asset.bin");
  await writeFile(file, "");
  await truncate(file, 129 * 1024 * 1024);
  await expect(captureSource(config, "app")).rejects.toThrow("capture limits");
});
it("keeps older captures containing package caches verifiable while rejecting source tampering", async () => {
  const { config } = await fixture();
  const capture = await captureSource(config, "app");
  await mkdir(join(capture.root, ".pnpm-store"));
  await writeFile(join(capture.root, ".pnpm-store/package"), "old package cache", { mode: 0o644 });
  // Format-1 captures made before cache exclusion included these entries.
  const digest = createHash("sha256")
    .update(JSON.stringify([".pnpm-store", "directory"]))
    .update(JSON.stringify([".pnpm-store/package", 0o644, Buffer.byteLength("old package cache")])).update("old package cache")
    .update(JSON.stringify(["src", "directory"]))
    .update(JSON.stringify(["src/App.tsx", 0o644, Buffer.byteLength("first source")])).update("first source").digest("hex");
  const event = turn();
  const source = { captureId: capture.captureId, digest, threadId: event.session_id, turnId: event.turn_id, model: event.model, connectionRevision: 1 };
  await privateJson(join(dirname(capture.root), "source.json"), source);
  await expect(capturedWorkspace(config, "app", source)).resolves.toBe(capture.root);
  const build = await prepareCapturedBuild(config, "app", source);
  expect(await readdir(build)).toEqual(["src"]);
  await writeFile(join(capture.root, "src/App.tsx"), "tampered");
  await expect(capturedWorkspace(config, "app", source)).rejects.toThrow("changed");
});
it("captures source once, rejects tampering and scopes build mounts to the captured app", async () => {
  const { config, live } = await fixture();
  const capture = await captureSource(config, "app");
  const event = turn();
  const source = { captureId: capture.captureId, digest: capture.digest, threadId: event.session_id, turnId: event.turn_id, model: event.model, connectionRevision: 1 };
  await privateJson(join(dirname(capture.root), "source.json"), source);
  await writeFile(join(live, "src/App.tsx"), "later edit");
  expect(await capturedWorkspace(config, "app", source)).toBe(capture.root);
  // A real Convex job round trip returns keys in a different order.
  const returned = Object.fromEntries(Object.entries(source).sort(([a], [b]) => a.localeCompare(b))) as typeof source;
  expect(await capturedWorkspace(config, "app", returned)).toBe(capture.root);
  await expect(capturedWorkspace(config, "app", { ...returned, turnId: "different-turn" })).rejects.toThrow("changed");
  expect(await readFile(join(capture.root, "src/App.tsx"), "utf8")).toBe("first source");
  const buildRoot = await prepareCapturedBuild(config, "app", source);
  expect(await executionWorkspace(config, buildRoot)).toMatchObject({ appId: "app" });
  await expect(executionWorkspace(config, capture.root)).rejects.toThrow();
  await writeFile(join(buildRoot, "pnpm-lock.yaml"), "generated by dependency install");
  expect(await capturedWorkspace(config, "app", source)).toBe(capture.root);
  await expect(capturedWorkspace(config, "other", source)).rejects.toThrow();
  await writeFile(join(capture.root, "src/App.tsx"), "tampered");
  await expect(capturedWorkspace(config, "app", source)).rejects.toThrow("changed");
});
it.each(["symlink", "hardlink"])("rejects %s source escapes without copying outside data", async kind => {
  const { config, live } = await fixture();
  const outside = join(config.root, "private"); await writeFile(outside, "secret");
  if (kind === "symlink") await symlink(outside, join(live, "escape")); else await link(outside, join(live, "escape"));
  await expect(captureSource(config, "app")).rejects.toThrow();
  expect(await readdir(join(config.root, "metadata/captures/app"))).toEqual([]);
});
it("keeps a durable exact capture through network loss and runner restart, without queuing unchanged turns", async () => {
  const { config, live } = await fixture();
  const enqueue = vi.fn().mockRejectedValueOnce(Error("offline")).mockResolvedValue("job-id");
  const previews = new NativePreviews(config, enqueue);
  await previews.prepare("app");
  await previews.complete("app", 1, turn());
  expect(await readdir(join(config.root, "metadata/captures/app"))).toEqual([]);
  await writeFile(join(live, "src/App.tsx"), "completed edit");
  const event = turn(); await previews.complete("app", 1, event);
  await writeFile(join(live, "src/App.tsx"), "next turn in progress");
  expect(await previews.flush()).toBe(1);
  const restarted = new NativePreviews(config, enqueue); await restarted.flush(); await restarted.flush();
  expect(enqueue).toHaveBeenCalledTimes(2);
  const source = enqueue.mock.calls[1][1];
  expect(source.model).toBe("native-selected-model");
  const workspace = await capturedWorkspace(config, "app", source);
  expect(await readFile(join(workspace, "src/App.tsx"), "utf8")).toBe("completed edit");
});
it("retries a blocked capture independently and releases captures only after all related jobs are removed", async () => {
  const { config, live } = await fixture();
  const enqueue = vi.fn().mockRejectedValueOnce(Error("blocked")).mockResolvedValue("job");
  const retained = vi.fn().mockResolvedValue(true);
  const previews = new NativePreviews(config, enqueue, retained);
  await previews.prepare("app");
  await writeFile(join(live,"src/App.tsx"),"edit one"); await previews.complete("app",1,turn());
  await writeFile(join(live,"src/App.tsx"),"edit two"); await previews.complete("app",1,turn());
  expect(await previews.flush()).toBe(1);
  expect(enqueue).toHaveBeenCalledTimes(2);
  expect(await previews.flush()).toBe(0);
  expect(await readdir(join(config.root,"metadata/captures/app"))).toHaveLength(2);
  retained.mockResolvedValue(false); await previews.flush();
  expect(await readdir(join(config.root,"metadata/captures/app"))).toEqual([]);
});
