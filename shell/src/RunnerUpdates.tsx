import { useEffect, useState, useRef } from "react";
import { request as hostedRequest } from "./hostedRequest";
import { useConvex, useQuery } from "convex/react";
import { AlertCircle, CheckCircle2, LoaderCircle } from "lucide-react";
import "./RunnerUpdates.css";
import { Button } from "@shell/components/ui/button";

type Choice = "now" | "next-restart" | "later";
type SavedChoice = { releaseId: string; choice: Choice; revision: number };

export function RunnerUpdates({
  machineId,
  runnerVersion,
}: {
  machineId: string;
  runnerVersion: string;
}) {
  const convex = useConvex();
  const data = useQuery("runnerUpdates:status" as any, { machineId });
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState<SavedChoice | null>(null);
  const [error, setError] = useState("");
  const [quitting, setQuitting] = useState(false);
  const [quitRevision, setQuitRevision] = useState<number | null>(null);
  const quitPending = useRef(false);
  const retryPending = useRef(false);
  const [forceAfterRetry, setForceAfterRetry] = useState<number | null>(null);
  const request =
    acknowledged && (data?.request?.revision ?? 0) < acknowledged.revision
      ? acknowledged
      : data?.request;
  const pending =
    request &&
    request.revision !== undefined &&
    request.revision !== data?.status.revision;
  const state = pending
    ? request.choice === "later"
      ? "available"
      : "scheduled"
    : data?.status.state;
  const requestedRelease = data?.releases.find(
    (item: any) => item.id === request?.releaseId,
  );
  const release =
    data?.releases.find((item: any) => item.id === selected) ??
    (["scheduled", "updating"].includes(state)
      ? requestedRelease
      : undefined) ??
    data?.available ??
    requestedRelease ??
    data?.releases.find((item: any) => item.version === runnerVersion);
  const targetVersion =
    requestedRelease?.version ?? data?.status.availableVersion;
  const message = pending ? "" : (data?.status.message ?? "");
  // Older runners report draining as "updating" with this message. Explain
  // their blocker immediately, without requiring a runner upgrade for feedback.
  const waiting =
    state === "updating" &&
    message.startsWith("Waiting for active work to finish");
  const quitRequested = waiting && quitRevision === request?.revision;
  const failed = state === "failed";
  const drainTimedOut = failed && message.startsWith("Active work did not finish within ten minutes.");
  const working =
    busy ||
    state === "updating" ||
    (state === "scheduled" && request?.choice === "now");
  let title = "Checking for updates…";
  let detail = "Reading this machine’s update status.";
  if (data) {
    detail = message;
    if (waiting) {
      title = "Waiting for active work";
      detail = `The restart to ${targetVersion} has not happened yet.`;
    } else if (failed) {
      title = "Update failed";
    } else if (state === "updating") {
      title =
        message.includes("Restoring") || message.includes("Recovering")
          ? "Restoring the previous runner"
          : message.startsWith("Checking")
            ? "Checking the new runner"
            : "Restarting runner";
    } else if (state === "scheduled") {
      title =
        request?.choice === "next-restart"
          ? "Scheduled for next restart"
          : "Update requested";
      detail =
        request?.choice === "next-restart"
          ? `Runner ${targetVersion} will install on the next runner restart.`
          : `Waiting for the runner to prepare ${targetVersion}.`;
    } else if (data.available) {
      title =
        request?.choice === "later" ? "Update postponed" : "Update available";
      detail = `Runner ${data.available.version} is available.`;
    } else {
      title = "Up to date";
      detail =
        state === "current" && targetVersion === runnerVersion
          ? `Updated to ${runnerVersion}.`
          : `Runner ${runnerVersion} is installed.`;
    }
  }

  async function choose(choice: Choice) {
    if (!release) return;
    setBusy(true);
    setError("");
    try {
      await convex.mutation("runnerUpdates:choose" as any, {
        machineId,
        releaseId: release.id,
        choice,
      });
      setAcknowledged({
        releaseId: release.id,
        choice,
        revision: (data.request?.revision ?? 0) + 1,
      });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not save the update choice.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function forceQuit() {
    if (quitPending.current || !waiting || !request?.revision) return;
    quitPending.current = true;
    setQuitting(true);
    setError("");
    try {
      await hostedRequest("/__softbox/quit-codex-for-update", "POST", { revision: request.revision });
      setQuitRevision(request.revision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not close native chats. Retry.");
    } finally {
      quitPending.current = false;
      setQuitting(false);
    }
  }

  async function retryAndForceQuit() {
    if (retryPending.current || !drainTimedOut || !release) return;
    retryPending.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await convex.mutation("runnerUpdates:choose" as any, {
        machineId, releaseId: release.id, choice: "now",
      });
      const revision = saved?.revision;
      if (!Number.isSafeInteger(revision) || revision < 1)
        throw new Error("Update saved. Refresh Settings before closing native chats.");
      setAcknowledged({ releaseId: release.id, choice: "now", revision });
      setForceAfterRetry(revision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not retry the update.");
    } finally {
      retryPending.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (forceAfterRetry === null) return;
    // The owner's click applies only to this revision. A later choice cancels
    // it, and no chat is closed before the controller has prepared the release.
    if ((request?.revision ?? 0) > forceAfterRetry ||
        (data?.status.revision === forceAfterRetry && failed)) {
      setForceAfterRetry(null);
    } else if (request?.revision === forceAfterRetry && waiting) {
      setForceAfterRetry(null);
      void forceQuit();
    }
  }, [forceAfterRetry, request?.revision, data?.status.revision, failed, waiting]);

  const disabled = !data?.supported || busy || state === "updating";
  const installed = release?.version === runnerVersion;
  const updateRequested =
    state === "scheduled" &&
    request?.choice === "now" &&
    request.releaseId === release?.id;
  let updateLabel = installed ? "Installed" : "Update and restart";
  if (updateRequested) updateLabel = "Update requested";
  if (state === "updating")
    updateLabel = waiting ? "Waiting to restart…" : "Updating…";
  if (busy) updateLabel = "Saving…";

  return (
    <section aria-label="Runner updates" className="runner-updates space-y-3">
      <h4>Runner updates</h4>
      <div
        className="runner-update-status"
        data-state={
          waiting ? "waiting" : failed ? "failed" : working ? "working" : "idle"
        }
        role={failed ? "alert" : "status"}
        aria-live="polite"
        aria-atomic="true"
      >
        <p>
          Installed runner: <strong>{runnerVersion}</strong>
        </p>
        <p className="runner-update-heading">
          {waiting || failed ? (
            <AlertCircle aria-hidden="true" size={16} />
          ) : working ? (
            <LoaderCircle
              aria-hidden="true"
              size={16}
              className="animate-spin"
            />
          ) : (
            <CheckCircle2 aria-hidden="true" size={16} />
          )}
          <strong>{busy ? "Saving update choice…" : title}</strong>
        </p>
        <p>{detail}</p>
        {(waiting || drainTimedOut) && (
          <>
            <p>Force quit closes all native chats on this machine and interrupts their running work so the update can continue.</p>
            <Button variant="destructive" size="sm" disabled={busy || quitting || quitRequested || !request?.revision} onClick={() => void (drainTimedOut ? retryAndForceQuit() : forceQuit())}>
              {quitting ? "Closing native chats…" : quitRequested ? "Chats closed. Waiting for restart…" : "Force quit native chats and update"}
            </Button>
            {quitRequested && <p>The update will continue when any other active work finishes.</p>}
          </>
        )}
        {forceAfterRetry !== null && <p>Preparing the update. native chats will close when it is ready to restart.</p>}
      </div>
      {data && !data.supported && (
        <p>
          Install the update controller on this machine to enable runner
          updates.
        </p>
      )}
      {data?.releases.length > 0 && (
        <>
          <label>
            Runner release{" "}
            <select
              value={release?.id ?? ""}
              disabled={busy || state === "updating"}
              onChange={(event) => setSelected(event.target.value)}
            >
              {data.releases.map((item: any) => (
                <option key={item.id} value={item.id}>
                  {item.version}
                  {item.version === runnerVersion ? " (installed)" : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              disabled={disabled || !release || installed || updateRequested}
              onClick={() => void choose("now")}
            >
              {updateLabel}
            </button>
            <button
              disabled={disabled || !release || installed}
              onClick={() => void choose("next-restart")}
            >
              Install on next restart
            </button>
            <button
              disabled={disabled || !release}
              onClick={() => void choose("later")}
            >
              Later
            </button>
          </div>
          <p>App files and data stay in place.</p>
          {release?.notes && (
            <details className="runner-release-notes" key={release.id}>
              <summary>Release notes</summary>
              <p className="whitespace-pre-wrap">{release.notes}</p>
            </details>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
