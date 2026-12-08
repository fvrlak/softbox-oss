import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Button } from "@shell/components/ui/button";
import { request } from "./hostedRequest";
export function PowerSettings() {
  const hosted = import.meta.env.VITE_WORKOS_AUTH === "1";
  const [checkedAt, setCheckedAt] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setCheckedAt(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const state = useQuery(
    "workspaceControl:status" as any,
    hosted ? { checkedAt } : "skip",
  );
  const control = useMutation("workspaceControl:request" as any);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = !hosted || pending || !state || Boolean(state.operation);
  const actions: string[] = state?.lifecycle ?? [];
  async function act(action: string) {
    if (busy) return;
    setPending(true);
    setError("");
    try {
      const result =
        action === "restart-runner"
          ? await request("/__softbox/restart-runner", "POST", {})
          : await control({ action });
      if (!result.accepted)
        setError("Another machine operation is in progress.");
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Machine control failed.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="space-y-4">
      <h3>Machine controls</h3>
      <p role="status">
        {!hosted
          ? "Machine controls are available in your hosted workspace."
          : `Machine status: ${state?.status ?? "checking"}`}
      </p>
      {state?.provider === "vps" && (
        <p>
          Server power is managed by your hosting provider. Start an offline VPS
          there or reconnect its runner.
        </p>
      )}
      {state?.provider === "daytona" && !actions.includes("start") && (
        <p>Connect Daytona infrastructure to enable machine power controls.</p>
      )}
      <div className="flex flex-wrap gap-3">
        {actions
          .filter(
            (action) =>
              action === "restart-runner" ||
              action === "restart" ||
              action ===
                (state?.status === "stopped" || state?.status === "offline"
                  ? "start"
                  : "stop"),
          )
          .map((action) => (
            <Button
              key={action}
              variant="secondary"
              disabled={
                busy ||
                (action === "restart-runner" &&
                  !["ready", "busy"].includes(state?.status))
              }
              onClick={() => void act(action)}
            >
              {
                {
                  start: "Start machine",
                  stop: "Shut down machine",
                  restart: "Restart machine",
                  "restart-runner": "Restart runner",
                }[action]
              }
            </Button>
          ))}
      </div>
      {actions.includes("restart-runner") && (
        <p>
          Restart runner restarts Softbox on this machine. App files and
          persistent services are retained. Finish active work first.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
