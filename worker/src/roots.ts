import { resolve } from "node:path";

/** Runtime code is released; app source belongs to the persistent workspace. */
export function runtimeRoot(fallback = process.cwd()): string {
  return resolve(process.env.SOFTBOX_RUNTIME_ROOT || fallback);
}
export function workspaceRoot(fallback = process.cwd()): string {
  return resolve(process.env.SOFTBOX_WORKSPACE_ROOT || fallback);
}
