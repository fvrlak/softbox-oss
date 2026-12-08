import { machineToken } from "../machines/credential";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { z } from "zod";
import { generateOpaqueAppId, normalizeAppSlug } from "../appIdentity";
import { discoverWrappedApps } from "../templates";
import { scaffoldSqliteStarter } from "../sqliteStarter";
import { runtimeRoot, workspaceRoot } from "../roots";
import { generateAppIcon } from "../generateAppIcon";
import { imageApiKey } from "./imageCredentials";

export const createAppInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    slug: z.string().trim().max(80).optional(),
    iconDescription: z.string().trim().max(4000).optional(),
    // Older open dialogs may still send this field; it is never an app-building brief.
    description: z.string().trim().max(4000).optional(),
  })
  .strict();

export function createAppHandler(projectRoot: string, logPath: string) {
  const workspace = workspaceRoot(projectRoot);
  let busy = false;
  const convex = new ConvexHttpClient(process.env.CONVEX_URL!);
  const create = async (
    raw: unknown,
    progress: (patch: Partial<Status>) => void,
  ) => {
    const input = createAppInput.parse(raw);
    const slug = normalizeAppSlug(input.slug || input.name);
    if (!slug || slug.length > 80)
      throw new Error("Choose a name using letters or numbers.");
    if (busy)
      throw new Error("Another app is being created. Wait for it to finish.");
    busy = true;
    const operation = `create:${randomUUID()}`;
    const token = machineToken();
    let locked = false;
    try {
      if (process.env.SOFTBOX_ENVIRONMENT) {
        await convex.mutation("deployment:beginCreate" as any, {
          token,
          operation,
        });
        locked = true;
      }
      let retryAppId: string | undefined;
      try {
        retryAppId = JSON.parse(
          await readFile(
            resolve(workspace, "apps", slug, ".softbox-starter.json"),
            "utf8",
          ),
        ).appId;
      } catch {}
      const appId =
        retryAppId ??
        discoverWrappedApps(projectRoot).apps.find((app) => app.slug === slug)
          ?.appId ??
        generateOpaqueAppId(
          discoverWrappedApps(projectRoot).apps.map((app) => app.appId),
        );
      progress({ appId });
      const registered = await convex.query("apps:getAppConfig" as any, {
        ...(token ? { _runtimeToken: token } : {}),
        appId,
      });
      if (registered)
        return {
          ok: true as const,
          appId,
          slug: registered.slug,
          name: registered.name,
        };
      const appRoot = await scaffoldSqliteStarter({
        runtimeRoot: runtimeRoot(projectRoot),
        workspace,
        slug,
        appId,
        name: input.name,
      });
      const iconSrc = await generateAppIcon({
        appRoot,
        name: input.name,
        brief:
          input.iconDescription ||
          input.description ||
          "Choose an icon inspired by the app name.",
        apiKey: imageApiKey,
      });
      progress({ iconSrc });
      await mkdir(resolve(logPath, ".."), { recursive: true });
      await new Promise<void>((done, reject) => {
        const child = spawn(
          "pnpm",
          [
            "new-app",
            slug,
            "--name",
            input.name,
            "--app-id",
            appId,
            "--",
            "--template",
            "react-ts",
          ],
          {
            cwd: projectRoot,
            env: process.env,
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
          },
        );
        const timer = setTimeout(() => {
          try {
            process.kill(-child.pid!, "SIGKILL");
          } catch {
            /* already exited */
          }
          reject(
            new Error(
              "App creation timed out. Check the app list before trying again.",
            ),
          );
        }, 180_000);
        const log = (chunk: Buffer) => {
          void appendFile(logPath, chunk).catch(() => {});
        };
        child.stdout.on("data", log);
        child.stderr.on("data", log);
        child.once("error", () => {
          clearTimeout(timer);
          reject(new Error("Could not start app creation."));
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          if (code === 0) done();
          else
            reject(
              new Error(
                "App creation failed before readiness. Starter source and existing records are preserved for retry; details are in the creation log.",
              ),
            );
        });
      });
      await convex.mutation("apps:updateAppMetadata" as any, {
        ...(machineToken()
          ? { _runtimeToken: machineToken() }
          : {}),
        appId,
        name: input.name,
        slug,
      });
      return { ok: true as const, appId, slug, name: input.name };
    } finally {
      try {
        if (locked)
          await convex.mutation("deployment:endCreate" as any, {
            token,
            operation,
          });
      } finally {
        busy = false;
      }
    }
  };
  // The persistent workspace process performs creation, not the short-lived proxy.
  // Polling keeps image generation/build time outside the HTTP request lifetime.
  type Status = {
    ok: boolean;
    operationId: string;
    pending?: boolean;
    error?: string;
    appId?: string;
    iconSrc?: string;
  };
  const operations = new Map<string, Status>();
  return async (raw: unknown): Promise<Status> => {
    const statusRequest = z
      .object({
        operationId: z.string().uuid(),
        includeIcon: z.boolean().optional(),
      })
      .strict()
      .safeParse(raw);
    if (statusRequest.success) {
      const status = operations.get(statusRequest.data.operationId);
      if (!status)
        throw new Error(
          "Creation status is unavailable. Check the app list, then retry with the same name and slug if needed.",
        );
      if (statusRequest.data.includeIcon === false) {
        const { iconSrc, ...withoutIcon } = status;
        return withoutIcon;
      }
      return status;
    }
    const input = createAppInput.parse(raw);
    if (busy)
      throw new Error("Another app is being created. Wait for it to finish.");
    const operationId = randomUUID();
    const pending = { ok: true, operationId, pending: true };
    operations.set(operationId, pending);
    // Keep a small history so a final poll still works after another creation starts.
    if (operations.size > 20)
      operations.delete(operations.keys().next().value!);
    void create(input, (patch) => {
      operations.set(operationId, {
        ...operations.get(operationId)!,
        ...patch,
      });
    }).then(
      (result) =>
        operations.set(operationId, {
          ...operations.get(operationId)!,
          ...result,
          operationId,
          pending: false,
        }),
      (error) =>
        operations.set(operationId, {
          ...operations.get(operationId)!,
          pending: false,
          ok: false,
          operationId,
          error:
            error instanceof Error ? error.message : "App creation failed.",
        }),
    );
    return pending;
  };
}
