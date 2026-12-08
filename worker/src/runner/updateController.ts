import { createPublicKey, verify } from "node:crypto";
import {
  runnerReleaseSchema,
  signedReleaseSchema,
  type RunnerRelease,
} from "../shared/runnerRelease";
import type {
  InstalledRunner,
  UpdateJournal,
  UpdateRequest,
} from "./updateState";

export class UpdateEnvironmentUnavailable extends Error {}

export function verifyRelease(
  request: UpdateRequest,
  publicKey: string,
): RunnerRelease {
  const signed = signedReleaseSchema.parse({
    payload: request.payload,
    signature: request.signature,
  });
  const key = createPublicKey(publicKey);
  if (
    key.asymmetricKeyType !== "ed25519" ||
    !verify(
      null,
      Buffer.from(signed.payload),
      key,
      Buffer.from(signed.signature, "base64"),
    )
  )
    throw new Error(
      "Release signature does not match the installed trust key.",
    );
  return runnerReleaseSchema.parse(JSON.parse(signed.payload));
}
export interface UpdateDriver {
  now(): number;
  boot(): Promise<string>;
  installed(): Promise<InstalledRunner>;
  prepare(release: RunnerRelease): Promise<void>;
  drained(): Promise<boolean>;
  authorize(revision: number): Promise<void>;
  replace(image: string, config: InstalledRunner["config"]): Promise<void>;
  healthy(version: string): Promise<boolean>;
  save(journal: UpdateJournal): Promise<void>;
}

// One step per tick. Every destructive boundary has a durable preceding state.
// On controller restart an uncertain switch rolls back; it never replays an edit.
export class UpdateController {
  constructor(
    readonly driver: UpdateDriver,
    readonly key: string,
    public journal: UpdateJournal | null,
  ) {}
  async save(patch: Partial<UpdateJournal>) {
    this.journal = { ...this.journal!, ...patch };
    await this.driver.save(this.journal);
  }
  async recover() {
    if (
      this.journal &&
      ["switching", "probing", "rollback"].includes(this.journal.phase)
    )
      await this.save({
        phase: "rollback",
        message: "Recovering the previous runner after interrupted activation.",
      });
  }
  async tick(request: UpdateRequest | null) {
    const d = this.driver;
    if (
      request &&
      (!this.journal || request.revision > this.journal.request.revision) &&
      (!this.journal ||
        ["scheduled", "done", "failed", "draining"].includes(
          this.journal.phase,
        ))
    ) {
      // Later can cancel draining, but cannot cancel a switch already in progress.
      let version = "unknown";
      let valid = true;
      try {
        version = verifyRelease(request, this.key).version;
      } catch {
        valid = false;
      }
      this.journal = {
        format: 1,
        request,
        version,
        phase: valid ? "scheduled" : "failed",
        observedBoot: await d.boot(),
        deadline: 0,
        message: valid
          ? "Update choice saved on this machine."
          : "Release verification failed. No runner files were changed.",
      };
      await d.save(this.journal);
    }
    const state = this.journal;
    if (!state || ["done", "failed"].includes(state.phase)) return;
    // Recovery uses the recorded previous identity even if a release was withdrawn.
    if (state.phase === "rollback") {
      if (!state.previous)
        throw new Error("Recovery identity missing; machine remains paused.");
      await d.replace(state.previous.image, state.previous.config);
      if (!(await d.healthy(state.previous.config.runnerVersion)))
        throw new Error(
          "Previous runner has not recovered; machine remains paused.",
        );
      await this.save({
        phase: "failed",
        message:
          "Update failed. The previous runner was restored; apps were preserved.",
      });
      return;
    }
    try {
      const release = verifyRelease(state.request, this.key);
      if (state.phase === "scheduled") {
        if (state.request.choice === "later") return;
        // Downloading does not activate. Images and old releases are never pruned.
        await d.prepare(release);
        if (
          state.request.choice === "next-restart" &&
          (await d.boot()) === state.observedBoot
        )
          return;
        await this.save({
          phase: "draining",
          deadline: d.now() + 10 * 60_000,
          message:
            "Waiting for active work to finish before restarting the runner.",
        });
        return;
      }
      if (state.phase === "draining") {
        if (!(await d.drained())) {
          if (d.now() >= state.deadline)
            await this.save({
              phase: "failed",
              message:
                "Active work did not finish within ten minutes. It was left running; choose Update and restart to retry.",
            });
          return;
        }
        const previous = await d.installed();
        await d.authorize(state.request.revision);
        await this.save({
          phase: "switching",
          previous,
          message:
            "Activating the verified runner. App requests are briefly paused.",
        });
        await d.replace(release.runnerImage, {
          ...previous.config,
          runnerVersion: release.version,
          toolchainImage: release.toolchainImage,
        });
        await this.save({
          phase: "probing",
          deadline: d.now() + 120_000,
          message: "Checking the new runner before accepting work.",
        });
        return;
      }
      if (state.phase === "probing") {
        if (await d.healthy(release.version))
          await this.save({
            phase: "done",
            message: "Runner updated. Existing apps and data were preserved.",
          });
        else if (d.now() >= state.deadline)
          await this.save({
            phase: "rollback",
            message: "Startup checks failed. Restoring the previous runner.",
          });
      }
    } catch (error) {
      if (
        error instanceof UpdateEnvironmentUnavailable &&
        state.phase === "scheduled"
      ) {
        await this.save({
          message: "Waiting for Docker to become available before preparing the update.",
        });
        return;
      }
      await this.save({
        phase:
          this.journal?.previous &&
          ["switching", "probing"].includes(this.journal.phase)
            ? "rollback"
            : "failed",
        message:
          "Update could not complete. Check release access, compatibility and free disk space.",
      });
    }
  }
}
