import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  MACHINE_OFFLINE_AFTER_MS,
  type ExecutionChoice,
  type HarnessConnection,
  type UpdateStatus,
} from "@shared/machineProtocol";

type HarnessStatus = {
  machineId: string;
  heartbeatAt: number | null;
  execution: ExecutionChoice | null;
  connections: HarnessConnection[];
  runnerUpdate?: UpdateStatus;
};

/** Activate connected Codex and keep saved harnesses on their current connection. */
export function useHarnessStatus(now: number) {
  const hosted = import.meta.env.VITE_WORKOS_AUTH === "1";
  const status = useQuery(
    "credentialSetup:status" as any,
    hosted ? {} : "skip",
  ) as HarnessStatus | null | undefined;
  const selectExecution = useMutation("machines:selectExecution" as any);
  const attempted = useRef<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const online = Boolean(
    status?.heartbeatAt && now - status.heartbeatAt < MACHINE_OFFLINE_AFTER_MS,
  );
  const saved = status?.execution;
  const replacement =
    online && !saved
      ? status?.connections.find((c) => c.harness === "codex" && c.ready)
      : online && saved
        ? status?.connections.find(
            (connection) =>
              connection.ready &&
              connection.harness === saved.harness &&
              (saved.harness === "codex" || connection.model === saved.model) &&
              connection.connectionRevision > saved.connectionRevision,
          )
        : undefined;
  const key =
    hosted && replacement
      ? JSON.stringify([
          status!.machineId,
          saved?.harness ?? null,
          saved?.model ?? null,
          saved?.connectionRevision ?? null,
          replacement.connectionRevision,
        ])
      : null;

  useEffect(() => {
    if (!key) {
      attempted.current = null;
      return;
    }
    if (attempted.current === key) return;
    attempted.current = key;
    setFailed(null);
    // The server compares the previous choice so another tab's new selection wins.
    void selectExecution({
      machineId: status!.machineId,
      execution: {
        harness: saved?.harness ?? "codex",
        model:
          !saved || saved.harness === "codex"
            ? replacement!.model
            : saved.model,
        connectionRevision: replacement!.connectionRevision,
      },
      expectedExecution: saved ?? null,
    }).catch(() => setFailed(key));
  }, [key, selectExecution]);

  let disabledReason: string | undefined;
  if (hosted) {
    if (status === undefined) {
      disabledReason = "Checking your harness connection…";
    } else if (!status) {
      disabledReason =
        "Connect a machine in Settings → Machines to edit this app.";
    } else if (!online) {
      disabledReason = "Machine offline. Start or reconnect it to use chat.";
    } else if (!saved && !key) {
      disabledReason =
        "Connect your coding tool in Settings → Harnesses to edit this app.";
    } else if (key) {
      disabledReason =
        failed === key
          ? "Could not sync your saved harness. Reconnect it in Settings → Harnesses."
          : saved?.harness !== "codex" && saved
            ? "Syncing your saved harness and model…"
            : "Connecting Codex…";
    } else if (
      saved &&
      !status.connections.some(
        (connection) =>
          connection.ready &&
          connection.harness === saved.harness &&
          (saved.harness === "codex" || connection.model === saved.model) &&
          connection.connectionRevision === saved.connectionRevision,
      )
    ) {
      disabledReason =
        saved.harness === "codex"
          ? "Codex is disconnected. Reconnect in Settings → Harnesses."
          : "Your saved harness or model is unavailable. Check Settings → Harnesses.";
    }
  }
  return { status, disabledReason };
}
