import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { chown, rm } from "node:fs/promises";
import { join } from "node:path";
import { safeId, type RunnerConfig } from "../runner/config";
import {
  terminalSizeSchema,
  type TerminalEvent,
  type TerminalSize,
  type NativeTurn,
} from "../shared/codexTerminal";
import { CredentialStore, readPrivate } from "./store";
import { MachineValidationUnavailable, validateHarnessMachine } from "./machine";
import { openCodexTerminal } from "./transport";
import type { AppReadAccess } from "../runner/appReadAccess";
import { HarnessError } from "./types";
import headless from "@xterm/headless";
import serialize from "@xterm/addon-serialize";
import { TerminalAttachments } from "../runner/terminalAttachments";
import type { TerminalImage } from "../shared/codexTerminal";

type Transport = Awaited<ReturnType<typeof openCodexTerminal>>;
const OUTPUT_LIMIT = 2 * 1024 * 1024;
const INPUT_LIMIT = 64 * 1024;
const VALIDATION_GRACE_MS = 30_000;

export class CodexTerminalSession {
  readonly id = randomUUID();
  readonly closed: Promise<void>;
  private listeners = new Set<(event: TerminalEvent) => void>();
  private output: Extract<TerminalEvent, { type: "output" }>[] = [];
  private outputBytes = 0;
  private sequence = 0;
  private exit?: Extract<TerminalEvent, { type: "exit" }>;
  private closing?: Promise<void>;
  private ended = false;
  private screen: InstanceType<typeof headless.Terminal>;
  private serializer = new serialize.SerializeAddon();
  private rendering: Promise<void> = Promise.resolve();
  private renderedSequence = 0;
  private renderBytes = 0;
  private dimensions: TerminalSize;

  constructor(
    readonly appId: string,
    readonly connectionRevision: number,
    private transport: Transport,
    finalize: () => Promise<void>,
    size: TerminalSize = { cols: 100, rows: 30 },
    private attachments?: TerminalAttachments,
  ) {
    this.dimensions = size;
    this.screen = new headless.Terminal({
      ...size,
      scrollback: 1000,
      allowProposedApi: true,
    });
    this.screen.loadAddon(this.serializer);
    // The runner answers terminal protocol queries even with no browser attached.
    this.screen.onData((data) => {
      void this.write(data).catch(() => {});
    });
    const decoder = new StringDecoder("utf8");
    const publish = (data: string) => {
      if (!data) return;
      const event = {
        type: "output" as const,
        sequence: ++this.sequence,
        data,
      };
      this.output.push(event);
      const bytes = Buffer.byteLength(data);
      this.renderBytes += bytes;
      if (this.renderBytes >= 512 * 1024) transport.child.stdout.pause();
      this.rendering = this.rendering.then(
        () =>
          new Promise<void>((resolve) => {
            this.screen.write(data, () => {
              this.renderedSequence = event.sequence;
              this.renderBytes -= bytes;
              if (this.renderBytes < 256 * 1024 && !this.ended)
                transport.child.stdout.resume();
              resolve();
            });
          }),
      );
      this.outputBytes += bytes;
      while (this.outputBytes > OUTPUT_LIMIT && this.output.length > 1)
        this.outputBytes -= Buffer.byteLength(this.output.shift()!.data);
      this.emit(event);
    };
    this.closed = new Promise<void>((resolve) => {
      const finish = (exitCode: number | null, signal: string | null) => {
        if (this.ended) return;
        this.ended = true;
        publish(decoder.end());
        void (async () => {
          let cleanupFailed = false;
          try {
            await transport.close();
            await finalize();
          } catch {
            cleanupFailed = true;
          }
          this.exit = {
            type: "exit",
            exitCode: cleanupFailed ? 1 : exitCode,
            signal,
          };
          this.emit(this.exit);
          this.listeners.clear();
          await this.rendering;
          this.screen.dispose();
          resolve();
        })();
      };
      transport.child.once("error", () => finish(1, null));
      transport.child.once("close", finish);
      if (
        transport.child.exitCode !== null &&
        transport.child.exitCode !== undefined
      )
        queueMicrotask(() =>
          finish(transport.child.exitCode, transport.child.signalCode),
        );
    });
    transport.child.stdout.on("data", (data: Buffer) =>
      publish(decoder.write(data)),
    );
    // Docker client diagnostics are not terminal bytes; never publish/log them.
    transport.child.stderr.resume();
  }

  get running() {
    return !this.ended && !this.closing;
  }
  get firstSequence() {
    return this.output[0]?.sequence ?? this.sequence + 1;
  }
  get sequenceCursor() {
    return this.sequence;
  }

  snapshot() {
    return this.rendering.then(() => ({
      sequence: this.renderedSequence,
      snapshot: this.serializer.serialize(),
      size: this.dimensions,
    }));
  }

  private emit(event: TerminalEvent) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }

  // Detach only removes a view. It does not send EOF, Ctrl+C, or kill Codex.
  attach(listener: (event: TerminalEvent) => void, afterSequence = 0) {
    if (
      !Number.isSafeInteger(afterSequence) ||
      afterSequence < 0 ||
      afterSequence > this.sequence
    )
      throw new Error("Invalid terminal output cursor");
    for (const event of this.output)
      if (event.sequence > afterSequence) listener(event);
    if (this.exit) listener(this.exit);
    else this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async write(data: string | Buffer) {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (!this.running) throw new Error("Terminal exited");
    if (
      bytes.length > INPUT_LIMIT ||
      this.transport.child.stdin.writableLength > 4 * INPUT_LIMIT
    )
      throw new Error("Terminal input limit exceeded");
    await new Promise<void>((resolve, reject) => {
      this.transport.child.stdin.write(bytes, (error) =>
        error ? reject(new Error("Terminal input failed")) : resolve(),
      );
    });
  }

  async resize(size: TerminalSize) {
    terminalSizeSchema.parse(size);
    if (!this.running) throw new Error("Terminal exited");
    await this.rendering;
    this.screen.resize(size.cols, size.rows);
    this.dimensions = size;
    await this.transport.resize(size);
  }

  interrupt() {
    return this.write("\x03");
  }
  async attachImage(image: TerminalImage) {
    if (!this.running || !this.attachments) throw new Error("Image attachments unavailable.");
    return this.attachments.save(image);
  }

  close() {
    return (this.closing ??= (async () => {
      if (!this.ended) await this.transport.close();
      await this.closed;
    })());
  }
}

// Owned by the runner process, never by a panel/socket/model selection.
export class CodexTerminalManager {
  private store: CredentialStore;
  private sessions = new Map<string, CodexTerminalSession>();
  private opening = new Map<string, Promise<CodexTerminalSession>>();
  private stopping = false;
  private checking = false;
  private lastValidatedAt = 0;
  private credentialQueue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval>;

  constructor(
    private config: RunnerConfig,
    private launch = openCodexTerminal,
    private integration?: {
      prepare(appId: string, revision: number): Promise<void>;
      complete(appId: string, revision: number, event: NativeTurn): Promise<void>;
    },
    private validate = validateHarnessMachine,
    private readApps?: (appId: string) => Promise<AppReadAccess>,
    readonly harness: "codex" | "opencode" = "codex",
  ) {
    this.store = new CredentialStore(config.root, harness);
    this.timer = setInterval(() => {
      void this.fence();
    }, 1000);
    this.timer.unref();
  }

  get size() {
    return new Set([...this.sessions.keys(), ...this.opening.keys()]).size;
  }
  has(appId: string) { return this.opening.has(appId) || this.sessions.get(appId)?.running === true; }
  editingApps() { return [...new Set([...this.opening.keys(), ...[...this.sessions.values()].filter(s => s.running).map(s => s.appId)])]; }

  current(appId: string, revision: number) {
    safeId.parse(appId);
    const session = this.sessions.get(appId);
    return session?.running && session.connectionRevision === revision
      ? session
      : undefined;
  }

  private credentials<T>(action: () => Promise<T>) {
    const task = this.credentialQueue.then(() =>
      this.store.withLock("execution", action),
    );
    this.credentialQueue = task.catch(() => {});
    return task;
  }

  async open(appId: string, connectionRevision: number, size: TerminalSize) {
    safeId.parse(appId);
    terminalSizeSchema.parse(size);
    if (!Number.isSafeInteger(connectionRevision) || connectionRevision < 1)
      throw new HarnessError("authentication");
    if (this.stopping) throw new Error("Terminal manager stopped");
    const pending = this.opening.get(appId);
    if (pending) {
      const session = await pending;
      if (session.connectionRevision !== connectionRevision)
        throw new HarnessError("authentication");
      return session;
    }
    const task = this.start(appId, connectionRevision, size);
    this.opening.set(appId, task);
    try {
      return await task;
    } finally {
      this.opening.delete(appId);
    }
  }

  private async start(appId: string, revision: number, size: TerminalSize) {
    await this.validate(this.config);
    this.lastValidatedAt = Date.now();
    const state = await this.store.state();
    if (!state.method || state.revision !== revision)
      throw new HarnessError("authentication");
    const existing = this.sessions.get(appId);
    if (existing?.running && existing.connectionRevision === revision)
      return existing;
    if (existing) await existing.close();
    return this.credentials(async () => {
      const state = await this.store.state();
      if (!state.method || state.revision !== revision)
        throw new HarnessError("authentication");
      const home = await this.store.terminalHome(appId, revision);
      let readAccess: AppReadAccess | undefined;
      try {
        const authFile = join(this.store.connectionHome(revision), this.harness === "opencode" ? "native-auth.json" : "auth.json");
        await readPrivate(authFile);
        await chown(authFile, 1000, 1000);
        await this.integration?.prepare(appId, revision);
        readAccess = await this.readApps?.(appId);
        const transport = await this.launch(this.config, home, appId, size,
          this.integration ? event => this.integration!.complete(appId, revision, event) : undefined,
          authFile, readAccess);
        const current = await this.store.state();
        if (this.stopping || !current.method || current.revision !== revision) {
          await transport.close();
          throw new HarnessError("authentication");
        }
        const session = new CodexTerminalSession(
          appId,
          revision,
          transport,
          async () => {
            // Authentication is shared by exact file mount, never copied back
            // from an app's stale placeholder. Histories and settings stay private.
            await rm(join(home, "auth.json"), { force: true });
            if (this.sessions.get(appId) === session) this.sessions.delete(appId);
          },
          size,
          new TerminalAttachments(this.config.root, appId),
        );
        this.sessions.set(appId, session);
        return session;
      } catch (error) {
        await readAccess?.close();
        await rm(join(home, "auth.json"), { force: true });
        throw error;
      }
    });
  }

  private async fence() {
    if (this.checking || !this.sessions.size) return;
    this.checking = true;
    try {
      const current = await this.store.state();
      await Promise.all(
        [...this.sessions.values()].map(async (session) => {
          if (
            !current.method ||
            current.revision !== session.connectionRevision
          )
            await session.close();
        }),
      );
      try {
        const remaining = VALIDATION_GRACE_MS - (Date.now() - this.lastValidatedAt);
        await this.validate(this.config, Math.max(1, Math.min(10000, remaining)));
        this.lastValidatedAt = Date.now();
      } catch (error) {
        // Brief control-plane outages must not kill a running native turn.
        // Explicit denial and local credential changes still close immediately;
        // prolonged loss of authorization verification closes after this grace.
        if (error instanceof MachineValidationUnavailable &&
            Date.now() - this.lastValidatedAt < VALIDATION_GRACE_MS) return;
        throw error;
      }
    } catch {
      await Promise.allSettled(
        [...this.sessions.values()].map((session) => session.close()),
      );
    } finally {
      this.checking = false;
    }
  }

  async close() {
    this.stopping = true;
    clearInterval(this.timer);
    await Promise.allSettled(this.opening.values());
    await Promise.all(
      [...this.sessions.values()].map((session) => session.close()),
    );
  }

  async closeSessions() {
    await Promise.allSettled(this.opening.values());
    await Promise.all(
      [...this.sessions.values()].map((session) => session.close()),
    );
  }
}
