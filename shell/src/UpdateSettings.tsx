import { useQuery } from "convex/react";
import { RunnerUpdates } from "./RunnerUpdates";

type Machine = { _id: string; runnerVersion: string; revokedAt?: number };

export function useRunnerUpdateStatus() {
  const hosted = import.meta.env.VITE_WORKOS_AUTH === "1";
  const connection = useQuery(
    "connections:status" as any,
    hosted ? {} : "skip",
  ) as { workspace: unknown } | undefined;
  const machines = useQuery(
    "machines:status" as any,
    hosted && connection?.workspace ? {} : "skip",
  ) as { activeMachineId: string | null; machines: Machine[] } | undefined;
  const machine =
    machines?.machines.find(
      (item) =>
        item._id === machines.activeMachineId && item.revokedAt === undefined,
    ) ?? null;
  const release = useQuery(
    "runnerUpdates:status" as any,
    machine ? { machineId: machine._id } : "skip",
  ) as { available: { version: string } | null } | undefined;
  return {
    hosted,
    machine,
    loading:
      hosted &&
      (connection === undefined ||
        Boolean(connection?.workspace && machines === undefined) ||
        Boolean(machine && release === undefined)),
    updateAvailable: Boolean(machine && release?.available),
  };
}

export function UpdateSettings({
  state,
}: {
  state: ReturnType<typeof useRunnerUpdateStatus>;
}) {
  if (!state.hosted)
    return <p>Software updates are available in your hosted workspace.</p>;
  if (state.loading) return <p role="status">Checking for updates…</p>;
  if (!state.machine)
    return <p>Connect a machine in Settings → Machines to receive updates.</p>;
  return (
    <RunnerUpdates
      key={state.machine._id}
      machineId={state.machine._id}
      runnerVersion={state.machine.runnerVersion}
    />
  );
}
