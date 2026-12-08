import {
  mkdir,
  readdir,
  readFile,
  writeFile,
  rename,
  rm,
  chmod,
  chown,
  open,
} from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { parse as parseToml, type TomlTable } from "smol-toml";
import { checkedDirectory } from "../runner/config";
import { HarnessError, type HarnessSession } from "./types";
const stateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    method: z.enum(["apiKey", "chatgpt"]).nullable(),
  })
  .strict();
export async function privateJson(path: string, data: unknown) {
  const temp = `${path}.${randomUUID()}`;
  try {
    await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
export async function readPrivate(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 128_000)
      throw new Error("Invalid private file");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

// Seed native defaults once, preserving the user's config text and any explicit
// permission settings. The persistent per-app home survives CLI/runner restarts.
export async function initializeTerminalConfig(home: string) {
  const path = join(home, "config.toml");
  let contents = "";
  try {
    contents = await readPrivate(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let config: TomlTable;
  try {
    config = parseToml(contents);
  } catch {
    // Parser errors can contain private configuration values.
    throw new Error(
      "Native Codex config.toml is invalid. Fix it before reopening Codex.",
    );
  }
  // Named permission profiles replace the legacy sandbox setting.
  if (config.default_permissions !== undefined) return;
  const defaults = [];
  if (config.approval_policy === undefined)
    defaults.push('approval_policy = "never"');
  if (config.sandbox_mode === undefined)
    defaults.push('sandbox_mode = "danger-full-access"');
  if (!defaults.length) return;
  const temporary = `${path}.${randomUUID()}`;
  try {
    await writeFile(temporary, defaults.join("\n") + "\n\n" + contents, {
      mode: 0o600,
      flag: "wx",
    });
    await chown(temporary, 1000, 1000);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
export class CredentialStore {
  readonly root: string;
  constructor(
    root: string,
    readonly harness: "codex" | "claude-code" | "opencode" = "codex",
  ) {
    this.root = join(root, "credentials", "harnesses", harness);
  }
  async initialize() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await checkedDirectory(this.root);
    await chmod(this.root, 0o700);
  }
  async state() {
    await this.initialize();
    try {
      return stateSchema.parse(
        JSON.parse(await readPrivate(join(this.root, "state.json"))),
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return { revision: 0, method: null };
      throw e;
    }
  }
  async withLock<T>(
    name: "setup" | "execution",
    action: () => Promise<T>,
  ): Promise<T> {
    await this.initialize();
    const path = join(this.root, `${name}.lock`);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch {
      throw new HarnessError("busy");
    }
    try {
      return await action();
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  }
  async advance(method: "apiKey" | "chatgpt" | null) {
    const state = { revision: (await this.state()).revision + 1, method };
    await privateJson(join(this.root, "state.json"), state);
    return state;
  }
  async home(revision: number) {
    if (!Number.isSafeInteger(revision) || revision < 1)
      throw new HarnessError("authentication");
    const path = join(this.root, `connection-${revision}`);
    await mkdir(path, { mode: 0o700 });
    await chown(path, 1000, 1000);
    return path;
  }
  connectionHome(revision: number) {
    return join(this.root, `connection-${revision}`);
  }
  sessionKey(appId: string, revision: number, model: string) {
    return createHash("sha256")
      .update(JSON.stringify([appId, this.harness, revision, model]))
      .digest("hex");
  }
  async sessionHome(appId: string, revision: number, model: string) {
    const path = join(
      this.root,
      `session-${this.sessionKey(appId, revision, model)}`,
    );
    await mkdir(path, { recursive: true, mode: 0o700 });
    await checkedDirectory(path);
    await chown(path, 1000, 1000);
    const auth = await readPrivate(
      join(this.connectionHome(revision), "auth.json"),
    );
    // Only native authentication is copied; no settings/plugins or another app's history.
    await privateJson(join(path, "auth.json"), JSON.parse(auth));
    await chown(join(path, "auth.json"), 1000, 1000);
    return path;
  }
  async terminalHome(appId: string, revision: number) {
    const key = createHash("sha256")
      .update(JSON.stringify([appId, this.harness, revision]))
      .digest("hex");
    const path = join(this.root, `terminal-${key}`);
    await mkdir(path, { recursive: true, mode: 0o700 });
    await checkedDirectory(path);
    await chown(path, 1000, 1000);
    if (this.harness !== "codex") return path;
    await initializeTerminalConfig(path);
    // No model in the identity and no custom-chat history/config migration.
    await privateJson(
      join(path, "auth.json"),
      JSON.parse(
        await readPrivate(join(this.connectionHome(revision), "auth.json")),
      ),
    );
    await chown(join(path, "auth.json"), 1000, 1000);
    return path;
  }
  async session(
    appId: string,
    revision: number,
    model: string,
  ): Promise<HarnessSession | undefined> {
    try {
      return JSON.parse(
        await readPrivate(
          join(
            this.root,
            `thread-${this.sessionKey(appId, revision, model)}.json`,
          ),
        ),
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  }
  async saveSession(session: HarnessSession) {
    await privateJson(
      join(
        this.root,
        `thread-${this.sessionKey(session.appId, session.connectionRevision, session.model)}.json`,
      ),
      session,
    );
  }
  async disconnect() {
    return this.withLock("setup", async () => {
      await this.advance(null);
      for (const name of await readdir(this.root))
        if (/^(connection-|session-|thread-|terminal-)/.test(name))
          await rm(join(this.root, name), { recursive: true, force: true });
    });
  }
}
