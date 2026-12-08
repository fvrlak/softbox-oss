import { readFileSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { UpdateStatus } from "../shared/machineProtocol";
import type { SignedRelease } from "../shared/runnerRelease";
import type { RunnerConfig } from "./config";

export type UpdateRequest = SignedRelease & {
  revision: number;
  choice: "now" | "next-restart" | "later";
};
export type InstalledRunner = { image: string; config: RunnerConfig };
export type UpdateJournal = {
  format: 1;
  request: UpdateRequest;
  version: string;
  phase:
    | "scheduled"
    | "draining"
    | "switching"
    | "probing"
    | "rollback"
    | "done"
    | "failed";
  observedBoot: string;
  deadline: number;
  previous?: InstalledRunner;
  message: string;
};
export function updatePath(root: string, name: string) {
  return join(root, "releases", `update-${name}.json`);
}
export function readUpdateJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
// fsync both data and rename: a power loss must not lose the recovery identity.
export async function durableJson(path: string, data: unknown) {
  const temporary = `${path}.${randomUUID()}`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(data));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    const parent = await open(dirname(path), "r");
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
export function updateBlocksWork(root: string) {
  try {
    const state = readUpdateJson<UpdateJournal>(updatePath(root, "journal"));
    if (
      state &&
      (state.format !== 1 ||
        ![
          "scheduled",
          "draining",
          "switching",
          "probing",
          "rollback",
          "done",
          "failed",
        ].includes(state.phase))
    )
      return true;
    return (
      !!state &&
      ["draining", "switching", "probing", "rollback"].includes(state.phase)
    );
  } catch {
    return true;
  } // Corrupt control metadata fails closed.
}
export function reportedUpdate(root: string): UpdateStatus {
  const state = readUpdateJson<UpdateJournal>(updatePath(root, "journal"));
  if (!state) return { state: "current" };
  return {
    state:
      state.phase === "done"
        ? "current"
        : state.phase === "failed"
          ? "failed"
          : state.phase === "scheduled"
            ? state.request.choice === "later"
              ? "available"
              : "scheduled"
            : "updating",
    revision: state.request.revision,
    choice: state.request.choice,
    availableVersion: state.version,
    message: state.message,
  };
}
