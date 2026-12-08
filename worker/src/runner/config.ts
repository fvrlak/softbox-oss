import { readFile, realpath, lstat } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";

export const imageId = z
  .string()
  .regex(/^(?:sha256:[a-f0-9]{64}|[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64})$/);
export const safeId = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const runnerConfigSchema = z
  .object({
    format: z.literal(1),
    provider: z.enum(["daytona", "vps"]),
    root: z
      .string()
      .refine(
        (p) =>
          isAbsolute(p) &&
          resolve(p) === p &&
          p !== "/" &&
          /^[a-zA-Z0-9/_-]+$/.test(p),
      ),
    toolchainImage: imageId,
    runnerVersion: z.string().min(1).max(128),
    convexUrl: z.string().url().optional(),
    workspaceId: z.string().min(1).optional(),
    registryHosts: z
      .array(z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,}$/))
      .max(32)
      .default(["registry.npmjs.org"]),
  })
  .strict();
export type RunnerConfig = z.infer<typeof runnerConfigSchema>;
export async function readRunnerConfig(
  path = process.env.SOFTBOX_RUNNER_CONFIG || "/etc/softbox/runner.json",
) {
  return runnerConfigSchema.parse(JSON.parse(await readFile(path, "utf8")));
}
export function appPaths(config: RunnerConfig, appId: string) {
  safeId.parse(appId);
  return Object.fromEntries(
    ["workspaces", "artifacts", "volumes"].map((kind) => [
      kind,
      join(config.root, kind, appId),
    ]),
  ) as Record<"workspaces" | "artifacts" | "volumes", string>;
}
// Mount roots and ancestors are controlled by the coordinator, never by jobs.
export async function checkedDirectory(path: string) {
  if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
    throw new Error("Unsafe mount directory");
  const parts = path.split(sep).filter(Boolean);
  let current = "/";
  for (const part of parts) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink())
      throw new Error("Unsafe mount ancestor");
  }
  return path;
}
