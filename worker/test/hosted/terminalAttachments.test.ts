// @vitest-environment node
import {
  mkdtemp,
  rm,
  readFile,
  readdir,
  mkdir,
  writeFile,
  symlink,
  lstat,
} from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  TerminalAttachments,
  terminalAttachmentDirectory,
} from "../../src/runner/terminalAttachments";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
const image = {
  type: "image" as const,
  id: "12345678-1234-4234-8234-123456789012",
  mime: "image/png" as const,
  data: png.toString("base64"),
};
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "terminal-images-"));
});
afterEach(async () => rm(root, { recursive: true, force: true }));
it("stores bounded images outside app source in a per-app directory readable by the native CLI", async () => {
  const store = new TerminalAttachments(root, "crm");
  const path = await store.save(image);
  expect(path).toMatch(/^\/softbox\/attachments\/[a-f0-9-]+\.png$/);
  const disk = join(root, "metadata/terminal-attachments/crm", basename(path));
  expect(await readFile(disk)).toEqual(png);
  expect((await lstat(disk)).mode & 0o777).toBe(0o444);
  expect(await store.save(image)).not.toBe(path);
  const other = await terminalAttachmentDirectory(root, "snake");
  expect(await readdir(other)).toEqual([]);
});
it("rejects disguised files, invalid base64 and oversized data before writing", async () => {
  const store = new TerminalAttachments(root, "crm");
  for (const input of [
    { ...image, data: Buffer.from("<script>bad</script>").toString("base64") },
    { ...image, data: "aaaa=" },
    { ...image, data: Buffer.alloc(2_000_001).toString("base64") },
  ])
    await expect(store.save(input)).rejects.toThrow();
});
it("bounds persistent attachment storage without deleting earlier images", async () => {
  const directory = await terminalAttachmentDirectory(root, "crm");
  for (let i = 0; i < 64; i++)
    await writeFile(join(directory, i + ".png"), png);
  await expect(
    new TerminalAttachments(root, "crm").save(image),
  ).rejects.toThrow("storage is full");
  expect((await readdir(directory)).length).toBe(64);
});
it("rejects unsafe app ids and symlinked attachment directories", async () => {
  await expect(terminalAttachmentDirectory(root, "../other")).rejects.toThrow();
  await mkdir(join(root, "metadata"));
  await mkdir(join(root, "outside"));
  await symlink(
    join(root, "outside"),
    join(root, "metadata/terminal-attachments"),
  );
  await expect(
    new TerminalAttachments(root, "crm").save(image),
  ).rejects.toThrow();
  expect(await readdir(join(root, "outside"))).toEqual([]);
});
