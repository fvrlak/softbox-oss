import { randomUUID } from "node:crypto";
import { mkdir, readdir, lstat, open, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { checkedDirectory, safeId } from "./config";
import {
  MAX_TERMINAL_IMAGE_BYTES,
  terminalImageSchema,
  type TerminalImage,
} from "../shared/codexTerminal";

export async function terminalAttachmentDirectory(root: string, appId: string) {
  safeId.parse(appId);
  let directory = await checkedDirectory(root);
  for (const segment of ["metadata", "terminal-attachments", appId]) {
    directory = join(directory, segment);
    await mkdir(directory, { mode: 0o755 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    await checkedDirectory(directory);
  }
  return directory;
}

export class TerminalAttachments {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private root: string,
    private appId: string,
  ) {}
  save(input: TerminalImage) {
    const task = this.queue.then(() => this.write(input));
    this.queue = task.catch(() => {});
    return task;
  }
  private async write(input: TerminalImage) {
    const image = terminalImageSchema.parse(input);
    const bytes = Buffer.from(image.data, "base64");
    if (
      !bytes.length ||
      bytes.length > MAX_TERMINAL_IMAGE_BYTES ||
      bytes.toString("base64") !== image.data
    )
      throw new TerminalAttachmentError("Images must be at most 2 MB.");
    const png = bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const webp =
      bytes.subarray(0, 4).toString() === "RIFF" &&
      bytes.subarray(8, 12).toString() === "WEBP";
    if (
      !{ "image/png": png, "image/jpeg": jpeg, "image/webp": webp }[image.mime]
    )
      throw new TerminalAttachmentError("Use a PNG, JPEG, or WebP image.");
    const directory = await terminalAttachmentDirectory(this.root, this.appId);
    const entries = await readdir(directory);
    let size = 0;
    for (const entry of entries)
      size += (await lstat(join(directory, entry))).size;
    if (entries.length >= 64 || size + bytes.length > 64_000_000)
      throw new TerminalAttachmentError(
        "This app’s image attachment storage is full.",
      );
    const name =
      randomUUID() +
      { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" }[
        image.mime
      ];
    const path = join(directory, name);
    const file = await open(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o444,
    );
    try {
      await file.writeFile(bytes);
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    } finally {
      await file.close();
    }
    return "/softbox/attachments/" + name;
  }
}
export class TerminalAttachmentError extends Error {}
