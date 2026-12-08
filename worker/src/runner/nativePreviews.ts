import { readdir, rm, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { z } from "zod";
import { appPaths, safeId, type RunnerConfig } from "./config";
import { captureSource, sourceDigest } from "./capturedSource";
import { nativeSourceSchema, type NativeTurn, type NativeSource } from "../shared/codexTerminal";
import { privateJson, readPrivate } from "../harnesses/store";

const pendingSchema = z.object({ source: nativeSourceSchema, summary: z.string().max(4000) }).strict();
// Durable outbox: network loss cannot substitute the later live workspace for
// the source that actually completed. Convex submission is idempotent by capture ID.
export class NativePreviews {
  private baselines = new Map<string, string>();
  constructor(private config: RunnerConfig, private enqueue: (appId: string, source: NativeSource, summary: string) => Promise<unknown>, private retained?: (appId: string, captureId: string) => Promise<boolean>, private harness: "codex" | "opencode" = "codex") {}
  async prepare(appId: string, revision?: number) {
    // An unsubmitted capture from a disconnected account cannot be authorized
    // by its replacement. The live app source remains available to the owner.
    if (revision !== undefined) {
      const parent = join(this.config.root, "metadata", "captures", appId);
      for (const id of await readdir(parent).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return []; throw e; })) {
        nativeSourceSchema.shape.captureId.parse(id);
        const directory = join(parent, id);
        let pending;
        try { pending = pendingSchema.parse(JSON.parse(await readPrivate(join(directory, "pending.json")))); }
        catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
        if (pending.source.connectionRevision !== revision && (pending.source.harness ?? "codex") === this.harness) await rm(directory, { recursive: true, force: true });
      }
    }
    this.baselines.set(appId, await sourceDigest(appPaths(this.config, appId).workspaces));
  }
  async complete(appId: string, revision: number, event: NativeTurn) {
    const parent = join(this.config.root, "metadata", "captures", appId);
    const existing = await readdir(parent).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return []; throw e; });
    if (existing.length >= 8) {
      if (await sourceDigest(appPaths(this.config, appId).workspaces) === this.baselines.get(appId)) return;
      throw new Error("Preview capture queue is full; finish or remove old failed runs");
    }
    const capture = await captureSource(this.config, appId);
    if (capture.digest === this.baselines.get(appId)) {
      await rm(dirname(capture.root), { recursive: true, force: true });
      return;
    }
    const source = nativeSourceSchema.parse({ ...(this.harness === "opencode" ? { harness: this.harness } : {}), captureId: capture.captureId, digest: capture.digest, threadId: event.session_id, turnId: event.turn_id, model: event.model, connectionRevision: revision });
    try {
      await privateJson(join(dirname(capture.root), "source.json"), source);
      // Keep terminal conversation and accidentally echoed credentials local.
      await privateJson(join(dirname(capture.root), "pending.json"), { source, summary: this.harness === "opencode" ? "Native OpenCode edits" : "Native Codex edits" });
    } catch (error) {
      await rm(dirname(capture.root), { recursive: true, force: true });
      throw error;
    }
    this.baselines.set(appId, capture.digest);
    // Admission is retried by the runner outbox if Convex is unavailable. Capture
    // itself is synchronous; builds do not hold the native completion hook.
  }
  async flush() {
    let failures = 0;
    const parent = join(this.config.root, "metadata", "captures");
    const apps = await readdir(parent).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return []; throw e; });
    for (const appId of apps) {
      safeId.parse(appId);
      for (const id of await readdir(join(parent, appId))) {
        try {
          nativeSourceSchema.shape.captureId.parse(id);
          const directory = join(parent, appId, id);
          const path = join(directory, "pending.json");
          let pending;
          try { pending = pendingSchema.parse(JSON.parse(await readPrivate(path))); }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
          if (pending) {
            if (pending.source.captureId !== id) throw new Error("Capture identity mismatch");
            await this.enqueue(appId, pending.source, pending.summary);
            await privateJson(join(directory, "queued.json"), { captureId: id });
            await rm(path);
          } else {
            let queued = false;
            try { queued = JSON.parse(await readPrivate(join(directory, "queued.json"))).captureId === id; }
            catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
            if (queued && this.retained && !await this.retained(appId, id)) await rm(directory, { recursive: true, force: true });
            // Recover a capture abandoned by a crash before durable admission.
            if (!queued && Date.now() - (await stat(directory)).mtimeMs > 3600000) await rm(directory, { recursive: true, force: true });
          }
        } catch { failures++; }
      }
    }
    return failures;
  }
}
