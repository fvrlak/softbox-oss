import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { RunnerConfig } from "../runner/config";
import { CredentialStore, privateJson, readPrivate } from "./store";
import { openCodex } from "./transport";
import {
  HarnessError,
  type HarnessAdapter,
  type HarnessSession,
  type HarnessStatus,
} from "./types";

export function assertSession(
  session: HarnessSession,
  appId: string,
  revision: number,
  model: string,
) {
  if (
    session.appId !== appId ||
    session.harness !== "codex" ||
    session.connectionRevision !== revision ||
    session.model !== model ||
    !/^[a-zA-Z0-9-]{1,128}$/.test(session.id)
  )
    throw new HarnessError("session");
}
// Defense in depth for native auth values accidentally echoed in model text.
export function secretRedactor(auth: unknown) {
  const secrets: string[] = [];
  const visit = (value: unknown) => {
    if (typeof value === "string" && value.length >= 12) secrets.push(value);
    else if (value && typeof value === "object")
      Object.values(value).forEach(visit);
  };
  visit(auth);
  return (text: string) =>
    secrets
      .reduce((result, secret) => result.split(secret).join("[redacted]"), text)
      .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, "[redacted]");
}
export async function apiModels(
  apiKey: string,
  request: typeof fetch = fetch,
): Promise<Set<string>> {
  try {
    const response = await request("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    const payload: any = await response.json();
    if (!Array.isArray(payload.data)) throw new Error();
    return new Set(
      payload.data
        .map((item: any) => item.id)
        .filter((id: unknown) => typeof id === "string"),
    );
  } catch {
    throw new HarnessError("authentication");
  }
}
export class CodexAdapter implements HarnessAdapter {
  readonly id = "codex" as const;
  readonly store: CredentialStore;
  constructor(
    readonly config: RunnerConfig,
    private open = openCodex,
  ) {
    this.store = new CredentialStore(config.root);
  }
  private async models(rpc: Awaited<ReturnType<typeof openCodex>>["rpc"]) {
    const models = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const result = await rpc.request("model/list", {
        cursor,
        limit: 100,
        includeHidden: false,
      });
      if (!Array.isArray(result.data)) throw new HarnessError("model");
      for (const item of result.data)
        if (
          !item.hidden &&
          typeof item.model === "string" &&
          /^[a-zA-Z0-9._:-]{1,128}$/.test(item.model)
        )
          models.add(item.model);
      cursor = result.nextCursor;
      if (!cursor) return [...models];
    }
    throw new HarnessError("model");
  }
  async status(): Promise<HarnessStatus> {
    try {
      return await this.readStatus();
    } catch (error) {
      throw error instanceof HarnessError
        ? error
        : new HarnessError("authentication");
    }
  }
  private async readStatus(): Promise<HarnessStatus> {
    const state = await this.store.state();
    const base = {
      harness: this.id,
      revision: state.revision,
      method: state.method,
      authenticated: false,
      models: [] as string[],
    };
    if (!state.method) return base;
    return this.store.withLock("execution", async () => {
      const transport = await this.open(
        this.config,
        this.store.connectionHome(state.revision),
      );
      try {
        const { account } = await transport.rpc.request("account/read", {
          refreshToken: true,
        });
        if (account?.type !== state.method) return base;
        let models = await this.models(transport.rpc);
        if (state.method === "apiKey") {
          const auth = JSON.parse(
            await readPrivate(
              join(this.store.connectionHome(state.revision), "auth.json"),
            ),
          );
          if (typeof auth.OPENAI_API_KEY !== "string")
            throw new HarnessError("authentication");
          const available = await apiModels(auth.OPENAI_API_KEY);
          models = models.filter((model) => available.has(model));
        }
        return { ...base, authenticated: true, models };
      } finally {
        await transport.close();
      }
    });
  }
  async login(
    method: "apiKey" | "chatgpt",
    apiKey?: string,
    onCode?: (code: { verificationUrl: string; userCode: string }) => void,
    signal?: AbortSignal,
  ) {
    return this.store.withLock("setup", async () =>
      this.store.withLock("execution", async () => {
        const previous = await this.store.state();
        const state = await this.store.advance(null); // Immediately fence every old session.
        const home = await this.store.home(state.revision);
        const transport = await this.open(this.config, home);
        try {
          if (method === "apiKey") {
            if (!apiKey || apiKey.length > 4096 || /\s/.test(apiKey))
              throw new HarnessError("authentication");
            await apiModels(apiKey);
            await transport.rpc.request("account/login/start", {
              type: "apiKey",
              apiKey,
            });
          } else {
            await new Promise<void>((resolve, reject) => {
              let loginId: string | undefined;
              const done = (error?: Error) => {
                clearTimeout(timer);
                signal?.removeEventListener("abort", abort);
                transport.rpc.off("notification", notification);
                transport.rpc.off("closed", closed);
                error ? reject(error) : resolve();
              };
              const abort = () => done(new HarnessError("cancelled"));
              const closed = () => done(new HarnessError("authentication"));
              const notification = (method: string, params: any) => {
                if (
                  method === "account/login/completed" &&
                  params.loginId === loginId
                )
                  done(
                    params.success
                      ? undefined
                      : new HarnessError("authentication"),
                  );
              };
              const timer = setTimeout(
                () => done(new HarnessError("authentication")),
                600_000,
              );
              signal?.addEventListener("abort", abort, { once: true });
              transport.rpc.on("notification", notification);
              transport.rpc.on("closed", closed);
              if (signal?.aborted) {
                abort();
                return;
              }
              void transport.rpc
                .request("account/login/start", { type: "chatgptDeviceCode" })
                .then((result) => {
                  const url = new URL(result.verificationUrl);
                  if (
                    result.type !== "chatgptDeviceCode" ||
                    url.origin !== "https://auth.openai.com"
                  )
                    throw new HarnessError("authentication");
                  loginId = result.loginId;
                  onCode?.({
                    verificationUrl: url.href,
                    userCode: result.userCode,
                  });
                })
                .catch(() => done(new HarnessError("authentication")));
            });
          }
          const { account } = await transport.rpc.request("account/read", {
            refreshToken: true,
          });
          if (account?.type !== method)
            throw new HarnessError("authentication");
          let models = await this.models(transport.rpc);
          if (method === "apiKey") {
            const available = await apiModels(apiKey!);
            models = models.filter((model) => available.has(model));
          }
          await privateJson(join(this.store.root, "state.json"), {
            revision: state.revision,
            method,
          });
          if (previous.revision)
            await rm(this.store.connectionHome(previous.revision), {
              recursive: true,
              force: true,
            });
          return {
            harness: this.id,
            revision: state.revision,
            method,
            authenticated: true,
            models,
          };
        } catch (error) {
          await rm(home, { recursive: true, force: true });
          throw error instanceof HarnessError
            ? error
            : new HarnessError("authentication");
        } finally {
          await transport.close();
        }
      }),
    );
  }
  async disconnect() {
    await this.store.disconnect();
  }
  async run(_input: Parameters<HarnessAdapter["run"]>[0]): Promise<never> {
    throw new Error("Codex edits use the native terminal. The custom Codex chat has been retired.");
  }
}
