import { chown, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { RunnerConfig } from "../runner/config";
import { checkedDirectory } from "../runner/config";
import { CredentialStore, privateJson, readPrivate } from "./store";
import {
  HarnessError,
  type HarnessAdapter,
  type HarnessSession,
} from "./types";
import { secretRedactor } from "./codex";
import { openHarnessProcess } from "./transport";
import { validateHarnessMachine } from "./machine";

export const NATIVE_VERSIONS = {
  "claude-code": "2.1.282",
  opencode: "1.18.32",
};
export type NativeHarness = keyof typeof NATIVE_VERSIONS;
export type NativeProvider = "anthropic" | "opencode";
type Auth = { provider: NativeProvider; apiKey: string };
export async function providerModels(
  auth: Auth,
  request: typeof fetch = fetch,
): Promise<string[]> {
  try {
    if (auth.provider === "opencode") {
      // Zen's catalog is public, even with an invalid key. Loading models does
      // not prove account access; the first edit checks credentials and credit.
      const response = await request("https://opencode.ai/zen/v1/models", {
        headers: { Authorization: `Bearer ${auth.apiKey}` },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error();
      }
      const body = (await response.json()) as any;
      if (!Array.isArray(body.data)) throw new Error();
      return body.data
        .map((model: any) => model.id)
        .filter(
          (id: unknown): id is string =>
            typeof id === "string" &&
            /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id),
        );
    }
    const models: string[] = [];
    let after = "";
    for (let page = 0; page < 10; page++) {
      const response = await request(
        `https://api.anthropic.com/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`,
        {
          headers: {
            "x-api-key": auth.apiKey,
            "anthropic-version": "2023-06-01",
          },
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error();
      }
      const body = (await response.json()) as any;
      if (!Array.isArray(body.data)) throw new Error();
      models.push(
        ...body.data
          .map((m: any) => m.id)
          .filter(
            (id: unknown): id is string =>
              typeof id === "string" &&
              /^claude-[a-zA-Z0-9._-]{1,120}$/.test(id),
          ),
      );
      if (!body.has_more) return models;
      if (typeof body.last_id !== "string") throw new Error();
      after = body.last_id;
    }
    throw new Error();
  } catch {
    throw new HarnessError("authentication");
  }
}

// Only normalized events cross the container boundary. Raw errors/tool output
// can contain credentials and must never enter hosted progress or logs.
export function nativeEvent(harness: NativeHarness, value: any) {
  if (harness === "claude-code") {
    return {
      session:
        typeof value.session_id === "string" ? value.session_id : undefined,
      progress: ["assistant", "stream_event"].includes(value.type),
      complete:
        value.type === "result" &&
        value.subtype === "success" &&
        !value.is_error,
      failed:
        value.type === "result" &&
        (value.subtype !== "success" || Boolean(value.is_error)),
      text:
        value.type === "result" && typeof value.result === "string"
          ? value.result
          : "",
    };
  }
  return {
    session: typeof value.sessionID === "string" ? value.sessionID : undefined,
    progress: ["text", "tool_use", "step_start"].includes(value.type),
    complete: value.type === "step_finish" && value.part?.reason === "stop",
    failed: value.type === "error",
    text:
      value.type === "text" && typeof value.part?.text === "string"
        ? value.part.text
        : "",
  };
}

export class NativeAdapter implements HarnessAdapter {
  readonly store: CredentialStore;
  constructor(
    readonly config: RunnerConfig,
    readonly id: NativeHarness,
    private open = openHarnessProcess,
  ) {
    this.store = new CredentialStore(config.root, id);
  }
  private async auth(revision: number): Promise<Auth> {
    const auth = JSON.parse(
      await readPrivate(
        join(this.store.connectionHome(revision), "native-auth.json"),
      ),
    );
    if (
      auth.provider !==
        (this.id === "claude-code" ? "anthropic" : "opencode") ||
      typeof auth.apiKey !== "string"
    )
      throw new HarnessError("authentication");
    return auth;
  }
  private async invoke(
    home: string,
    auth: Auth,
    input: object,
    appId?: string,
    signal?: AbortSignal,
    onEvent?: (event: any) => void,
  ) {
    const transport = await this.open(this.config, home, appId, {
      harness: this.id,
      provider: auth.provider,
    });
    let output = "",
      pending = "",
      bytes = 0;
    const abort = () => {
      void transport.close().catch(() => {});
    };
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, appId ? 30 * 60_000 : 20_000);
    try {
      if (signal?.aborted) throw new HarnessError("cancelled");
      await new Promise<void>((resolve, reject) => {
        transport.child.stdout!.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 4_000_000) {
            abort();
            reject(new HarnessError("failed"));
            return;
          }
          if (!onEvent) {
            output += chunk;
            return;
          }
          pending += chunk.toString("utf8");
          let end: number;
          while ((end = pending.indexOf("\n")) >= 0) {
            const line = pending.slice(0, end);
            pending = pending.slice(end + 1);
            try {
              if (line.trim()) onEvent(JSON.parse(line));
            } catch {
              abort();
              reject(new HarnessError("failed"));
              return;
            }
          }
        });
        // Drain stderr without retaining or forwarding it.
        transport.child.stderr!.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 4_000_000) {
            abort();
            reject(new HarnessError("failed"));
          }
        });
        transport.child.once("error", () =>
          reject(new HarnessError("unavailable")),
        );
        transport.child.once("close", (code) =>
          code === 0
            ? resolve()
            : reject(
                new HarnessError(signal?.aborted ? "cancelled" : "failed"),
              ),
        );
        transport.child.stdin!.on("error", () => {});
        transport.child.stdin!.end(JSON.stringify(input));
      });
      if (signal?.aborted) throw new HarnessError("cancelled");
      return output;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      await transport.close();
    }
  }
  private async models(home: string, auth: Auth) {
    const available = await providerModels(auth);
    if (this.id === "claude-code") return available;
    const native = await this.invoke(home, auth, { operation: "models" });
    return [
      ...new Set(
        native
          .split(/\s+/)
          .filter(
            (id) =>
              id.startsWith(`${auth.provider}/`) &&
              available.includes(id.slice(auth.provider.length + 1)),
          ),
      ),
    ].slice(0, 200);
  }
  async status() {
    const state = await this.store.state();
    if (!state.method)
      return { harness: this.id, ...state, authenticated: false, models: [] };
    return this.store.withLock("execution", async () => {
      const auth = await this.auth(state.revision);
      return {
        harness: this.id,
        ...state,
        authenticated: true,
        models: await this.models(
          this.store.connectionHome(state.revision),
          auth,
        ),
      };
    });
  }
  async login(apiKey: string) {
    const provider = this.id === "claude-code" ? "anthropic" : "opencode";
    if (!apiKey || apiKey.length > 4096 || /\s/.test(apiKey))
      throw new HarnessError("authentication");
    return this.store.withLock("setup", () =>
      this.store.withLock("execution", async () => {
        const state = await this.store.advance(null);
        const home = await this.store.home(state.revision);
        try {
          const auth: Auth = { apiKey, provider };
          await privateJson(join(home, "native-auth.json"), auth);
          await chown(join(home, "native-auth.json"), 1000, 1000);
          const models = await this.models(home, auth);
          if (!models.length) throw new HarnessError("model");
          await privateJson(join(this.store.root, "state.json"), {
            revision: state.revision,
            method: "apiKey",
          });
          return {
            harness: this.id,
            revision: state.revision,
            method: "apiKey" as const,
            authenticated: true,
            models,
          };
        } catch (error) {
          await rm(home, { recursive: true, force: true });
          throw error instanceof HarnessError
            ? error
            : new HarnessError("authentication");
        }
      }),
    );
  }
  disconnect() {
    return this.store.disconnect();
  }
  async run(input: Parameters<HarnessAdapter["run"]>[0]) {
    try {
      return await this.execute(input);
    } catch (error) {
      throw error instanceof HarnessError ? error : new HarnessError("failed");
    }
  }
  private async execute(input: Parameters<HarnessAdapter["run"]>[0]) {
    return this.store.withLock("execution", async () => {
      await validateHarnessMachine(this.config);
      const state = await this.store.state();
      if (!state.method || state.revision !== input.connectionRevision)
        throw new HarnessError("authentication");
      const auth = await this.auth(state.revision);
      if (
        !(
          await this.models(this.store.connectionHome(state.revision), auth)
        ).includes(input.model)
      )
        throw new HarnessError("model");
      const previous =
        input.session ??
        (await this.store.session(input.appId, state.revision, input.model));
      if (
        previous &&
        (previous.appId !== input.appId ||
          previous.harness !== this.id ||
          previous.model !== input.model ||
          previous.connectionRevision !== state.revision ||
          !/^[\w-]{1,128}$/.test(previous.id))
      )
        throw new HarnessError("session");
      const home = join(
        this.store.root,
        `session-${this.store.sessionKey(input.appId, state.revision, input.model)}`,
      );
      await mkdir(home, { recursive: true, mode: 0o700 });
      await checkedDirectory(home);
      await chown(home, 1000, 1000);
      await privateJson(join(home, "native-auth.json"), auth);
      await chown(join(home, "native-auth.json"), 1000, 1000);
      const abort = new AbortController();
      const signal = input.signal
        ? AbortSignal.any([input.signal, abort.signal])
        : abort.signal;
      let checking = false;
      const timer = setInterval(() => {
        if (checking) return;
        checking = true;
        void Promise.all([
          this.store.state(),
          validateHarnessMachine(this.config),
        ])
          .then(([s]) => {
            if (!s.method || s.revision !== state.revision) abort.abort();
          })
          .catch(() => abort.abort())
          .finally(() => {
            checking = false;
          });
      }, 2000);
      let sessionId = "",
        text = "",
        complete = false,
        failed = false,
        lastProgress = 0;
      try {
        await this.invoke(
          home,
          auth,
          {
            operation: "run",
            model: input.model,
            prompt: input.prompt,
            session: previous?.id,
          },
          input.appId,
          signal,
          (value) => {
            const event = nativeEvent(this.id, value);
            if (event.session) sessionId = event.session;
            failed ||= event.failed;
            complete ||= event.complete;
            text = (text + secretRedactor(auth)(event.text)).slice(-16000);
            if (event.progress && Date.now() - lastProgress > 1000) {
              lastProgress = Date.now();
              input.onProgress?.(
                "The selected harness is working on your app.",
              );
            }
          },
        );
        if (signal.aborted) throw new HarnessError("cancelled");
        if (failed || !complete || !/^[\w-]{1,128}$/.test(sessionId))
          throw new HarnessError("failed");
        await validateHarnessMachine(this.config);
        if ((await this.store.state()).revision !== state.revision)
          throw new HarnessError("authentication");
        const session: HarnessSession = {
          appId: input.appId,
          harness: this.id,
          model: input.model,
          connectionRevision: state.revision,
          id: sessionId,
        };
        await this.store.saveSession(session);
        return { session, text, resumed: Boolean(previous) };
      } finally {
        clearInterval(timer);
        await rm(join(home, "native-auth.json"), { force: true });
        // Only mount-root files are unlinked by the trusted coordinator. Native
        // subdirectory cleanup stays inside the container to avoid host traversal.
        await rm(join(home, "opencode-auth.json"), { force: true });
      }
    });
  }
}
