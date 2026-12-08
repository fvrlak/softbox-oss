import {
  generateKeyPair,
  exportJWK,
  importJWK,
  compactDecrypt,
  type JWK,
} from "jose";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { keyFingerprint, sealCredential } from "../shared/credentialEnvelope";
import { privateJson, readPrivate } from "./store";
import { CodexAdapter } from "./codex";
import { NativeAdapter } from "./native";
import { harnessAdapter } from "./registry";
import {
  FeatureStore,
  featureConsumers,
  type FeatureConsumer,
} from "../features/store";
import type { RunnerConfig } from "../runner/config";
import { ConvexHttpClient } from "convex/browser";

const message = z
  .object({
    grantId: z.string(),
    machineId: z.string(),
    workspaceId: z.string(),
    nonce: z.string(),
    expiresAt: z.number(),
    consumer: z.enum([
      "codex",
      "claude-code",
      "opencode",
      "images",
      "voice",
      "github",
    ]),
    action: z.enum(["api-key", "device-login", "disconnect", "status"]),
    apiKey: z.string().max(4096).optional(),
    replyKey: z
      .object({
        kty: z.literal("RSA"),
        n: z.string().max(1024),
        e: z.literal("AQAB"),
      })
      .strict(),
  })
  .strict();
export async function machineEncryptionKey(root: string) {
  const directory = join(root, "credentials");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "encryption-key.json");
  let privateKey: JWK;
  try {
    privateKey = JSON.parse(await readPrivate(path));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    const pair = await generateKeyPair("RSA-OAEP-256", {
      modulusLength: 3072,
      extractable: true,
    });
    privateKey = await exportJWK(pair.privateKey);
    // Exclusive creation prevents two launchers silently publishing different keys.
    const { writeFile } = await import("node:fs/promises");
    try {
      await writeFile(path, JSON.stringify(privateKey), {
        mode: 0o600,
        flag: "wx",
      });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      privateKey = JSON.parse(await readPrivate(path));
    }
  }
  const publicKey = { kty: "RSA", n: privateKey.n!, e: privateKey.e! };
  return {
    privateKey,
    publicKey,
    fingerprint: await keyFingerprint(publicKey),
  };
}
export async function openSetup(
  envelope: string,
  key: JWK,
  grant: {
    _id: string;
    machineId: string;
    workspaceId: string;
    nonce: string;
    expiresAt: number;
    action?: string;
    allowDeviceLogin?: boolean;
  },
) {
  const result = await compactDecrypt(
    envelope,
    await importJWK(key, "RSA-OAEP-256"),
    {
      keyManagementAlgorithms: ["RSA-OAEP-256"],
      contentEncryptionAlgorithms: ["A256GCM"],
    },
  );
  if (result.protectedHeader.typ !== "softbox-credential+json")
    throw new Error("Invalid setup envelope");
  const input = message.parse(
    JSON.parse(new TextDecoder().decode(result.plaintext)),
  );
  if (
    input.grantId !== grant._id ||
    input.machineId !== grant.machineId ||
    input.workspaceId !== grant.workspaceId ||
    input.nonce !== grant.nonce ||
    input.expiresAt !== grant.expiresAt ||
    input.expiresAt <= Date.now()
  )
    throw new Error("Invalid setup scope");
  if (grant.action !== undefined && input.action !== grant.action)
    throw new Error("Setup action does not match its grant");
  if (input.action === "device-login" && grant.allowDeviceLogin !== true)
    throw new Error("Use a provider API key");
  return input;
}
export class CredentialEnrollment {
  private active = new Set<Promise<void>>();
  get busy() {
    return this.active.size > 0;
  }
  constructor(
    private config: RunnerConfig,
    private adapter: CodexAdapter,
    private terminal?: {
      beforeChange: (consumer?: string) => Promise<void>;
      nativeStatus?: () => ReturnType<CodexAdapter["status"]>;
      status: () => ReturnType<CodexAdapter["status"]>;
    },
  ) {}
  async poll(client: ConvexHttpClient, token: string) {
    const key = await machineEncryptionKey(this.config.root);
    await client.mutation("credentialSetup:publishKey" as any, {
      token,
      publicKey: JSON.stringify(key.publicKey),
    });
    if (this.active.size) return;
    const grant = await client.mutation("credentialSetup:take" as any, {
      token,
    });
    if (!grant) return;
    const task = (async () => {
      let input: z.infer<typeof message>;
      try {
        input = await openSetup(grant.envelope, key.privateKey, grant);
      } catch {
        await client.mutation("credentialSetup:finish" as any, {
          token,
          grantId: grant._id,
          failed: true,
        });
        return;
      }
      const reply = async (value: unknown, finished: boolean) => {
        const envelope = await sealCredential(input.replyKey, {
          grantId: grant._id,
          ...(value as object),
        });
        await client.mutation("credentialSetup:finish" as any, {
          token,
          grantId: grant._id,
          envelope,
          finished,
        });
      };
      // Recheck machine revocation while a login waits for human authorization.
      const abort = new AbortController();
      const timer = setInterval(() => {
        void client
          .query("machines:reconnect" as any, { token, protocolVersion: 1 })
          .catch(() => abort.abort());
      }, 2000);
      try {
        if (featureConsumers.includes(input.consumer as FeatureConsumer)) {
          const store = new FeatureStore(this.config.root);
          const consumer = input.consumer as FeatureConsumer;
          if (input.action === "device-login")
            throw new Error("Unsupported login");
          if (input.action === "disconnect") await store.disconnect(consumer);
          const status =
            input.action === "api-key"
              ? await store.save(consumer, input.apiKey ?? "")
              : await store.status(consumer);
          await reply({ status }, true);
          return;
        }
        const adapter =
          input.consumer === "codex"
            ? this.adapter
            : (harnessAdapter(
                this.config,
                input.consumer as "claude-code" | "opencode",
              ) as NativeAdapter);
        if (adapter instanceof NativeAdapter) {
          if (input.consumer === "opencode" && input.action !== "status") await this.terminal?.beforeChange(input.consumer);
          if (input.action === "device-login")
            throw new Error("Use a provider API key");
          if (input.action === "disconnect") await adapter.disconnect();
          const status =
            input.action === "api-key"
              ? await adapter.login(input.apiKey ?? "")
              : input.consumer === "opencode" && this.terminal?.nativeStatus ? await this.terminal.nativeStatus() : await adapter.status();
          await reply({ status }, true);
          return;
        }
        if (input.action !== "status") await this.terminal?.beforeChange();
        if (input.action === "disconnect") await adapter.disconnect();
        const result =
          input.action === "api-key"
            ? await this.adapter.login("apiKey", input.apiKey)
            : input.action === "device-login"
              ? await this.adapter.login(
                  "chatgpt",
                  undefined,
                  (code) => {
                    void reply({ login: code }, false).catch(() =>
                      abort.abort(),
                    );
                  },
                  abort.signal,
                )
              : await (this.terminal?.status() ?? this.adapter.status());
        await reply({ status: result }, true);
      } catch {
        await reply(
          { error: "Connection failed. Retry or reconnect on your machine." },
          true,
        ).catch(() => {});
      } finally {
        clearInterval(timer);
      }
    })();
    this.active.add(task);
    void task.finally(() => this.active.delete(task)).catch(() => {});
  }
}
