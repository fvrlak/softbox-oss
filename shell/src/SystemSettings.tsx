import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@shell/components/ui/button";
import type { SystemStatus } from "@shared/systemStatus";
import { PerformancePanel } from "./PerformancePanel";

function bytes(value: number) {
  const gib = value / 1024 ** 3;
  return gib >= 1
    ? `${gib.toFixed(1)} GB`
    : `${(value / 1024 ** 2).toFixed(0)} MB`;
}
function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "Less than a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? `${hours} hr ${minutes % 60} min`
    : `${Math.floor(hours / 24)} days ${hours % 24} hr`;
}
function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-6 py-2">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right">{value}</dd>
    </div>
  );
}
function Usage({
  label,
  used,
  total,
}: {
  label: string;
  used: number;
  total: number;
}) {
  const percentage =
    total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0;
  return (
    <div className="space-y-2">
      <div className="flex justify-between gap-3 text-xs">
        <span>{label}</span>
        <span className="text-muted-foreground">
          {bytes(used)} / {bytes(total)}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percentage)}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary"
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  );
}

export function SystemSettings({ active }: { active: boolean }) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/__softbox/system", {
        cache: "no-store",
        signal: AbortSignal.any([next.signal, AbortSignal.timeout(8000)]),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok)
        throw new Error(
          data?.error ||
            "System information is unavailable. The runtime may be stopped or this release may not support system information yet.",
        );
      if (!data?.machine || !data?.services)
        throw new Error("System information is unavailable from this runtime.");
      if (!next.signal.aborted) setStatus(data);
    } catch (error) {
      if (!next.signal.aborted)
        setError(
          error instanceof Error
            ? error.message
            : "Could not read system information.",
        );
    } finally {
      if (!next.signal.aborted) setPending(false);
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    void refresh();
    return () => controller.current?.abort();
  }, [active, refresh]);

  return (
    <div className="space-y-6">
      {import.meta.env.VITE_WORKOS_AUTH === "1" && (
        <PerformancePanel active={active} />
      )}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-medium">System details</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            The machine running your Softbox backend.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void refresh()}
          disabled={pending}
        >
          <RefreshCw className={pending ? "animate-spin" : ""} />
          Refresh
        </Button>
      </div>
      {pending && !status && (
        <p role="status" className="text-muted-foreground">
          Reading system information…
        </p>
      )}
      {error && (
        <div role="alert" className="rounded-lg bg-destructive/5 p-3 text-sm">
          {error}
          {status && (
            <p className="mt-1 text-muted-foreground">
              Showing the last successful reading.
            </p>
          )}
        </div>
      )}
      {status && (
        <>
          <div className="rounded-lg bg-muted/40 p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="font-medium">{status.machine.hostname}</span>
              <span className="rounded-md bg-secondary px-2 py-0.5 text-xs">
                {status.location}
              </span>
              <span className="text-xs capitalize text-muted-foreground">
                {status.environment}
              </span>
            </div>
            <dl className="text-sm">
              <Detail
                label="Operating system"
                value={`${status.machine.platform} ${status.machine.release} · ${status.machine.architecture}`}
              />
              <Detail
                label="Processor"
                value={
                  status.location === "Daytona"
                    ? status.machine.cpuModel
                    : `${status.machine.cpuModel} · ${status.machine.cpuCores} available cores`
                }
              />
              <Detail
                label={
                  status.location === "Daytona"
                    ? "Host uptime"
                    : "Machine uptime"
                }
                value={duration(status.machine.uptime)}
              />
              {status.location === "Local" && (
                <Detail
                  label="CPU load (1 / 5 / 15 min)"
                  value={status.machine.loadAverage
                    .map((value) => value.toFixed(2))
                    .join(" / ")}
                />
              )}
              {status.runtime.sandboxId && (
                <Detail
                  label="Daytona workspace"
                  value={status.runtime.sandboxId}
                />
              )}
            </dl>
          </div>
          {status.location === "Local" && (
            <div className="space-y-4 rounded-lg bg-muted/40 p-4">
              <h3 className="font-medium">Resources</h3>
              <Usage
                label="OS memory in use"
                used={status.machine.memoryTotal - status.machine.memoryFree}
                total={status.machine.memoryTotal}
              />
              {status.machine.disk && (
                <Usage
                  label="Workspace filesystem used / reserved"
                  used={
                    status.machine.disk.total - status.machine.disk.available
                  }
                  total={status.machine.disk.total}
                />
              )}
              <p className="text-xs text-muted-foreground">
                OS-reported totals can include resources shared with other
                containers.
              </p>
              <dl className="text-sm">
                {status.machine.memoryLimit && (
                  <Detail
                    label="Runtime memory limit"
                    value={bytes(status.machine.memoryLimit)}
                  />
                )}
                <Detail
                  label="API process memory"
                  value={bytes(status.runtime.memory)}
                />
              </dl>
            </div>
          )}
          <section className="space-y-3">
            <h3 className="font-medium">Services</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {Object.entries(status.services).map(([key, value]) => (
                <div
                  key={key}
                  className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-2.5"
                >
                  <span>
                    {
                      (
                        {
                          api: "Runtime API",
                          worker: "Agent worker",
                          redis: "Redis queue",
                          storage: "Artifact storage",
                          convex: "Convex backend",
                        } as Record<string, string>
                      )[key]
                    }
                  </span>
                  <span
                    className={`flex items-center gap-2 text-xs ${value === "running" ? "text-emerald-400" : value === "unavailable" ? "text-amber-400" : "text-muted-foreground"}`}
                  >
                    <span className="size-1.5 rounded-full bg-current" />
                    {value === "running"
                      ? "Online"
                      : value === "unavailable"
                        ? "Unavailable"
                        : "Unknown"}
                  </span>
                </div>
              ))}
            </div>
          </section>
          <section className="space-y-3">
            <h3 className="font-medium">Agent activity</h3>
            {status.queue && (
              <p className="text-sm text-muted-foreground">
                {status.queue.active} active · {status.queue.waiting} queued ·{" "}
                {status.queue.delayed} delayed · {status.queue.failed} failed
                queue entries
              </p>
            )}
            {status.jobs === null ? (
              <p className="text-muted-foreground">
                Job information is unavailable.
              </p>
            ) : status.jobs.length === 0 ? (
              <p className="text-muted-foreground">
                No pending or running jobs.
              </p>
            ) : (
              <ul className="rounded-lg bg-muted/40">
                {status.jobs.map((job) => (
                  <li key={job.id} className="flex justify-between gap-3 p-3">
                    <div>
                      <p className="font-medium">{job.appId}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Submitted {new Date(job.submittedAt).toLocaleString()}
                      </p>
                    </div>
                    <span className="text-xs capitalize text-muted-foreground">
                      {job.status}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {status.jobsTruncated && (
              <p className="text-xs text-muted-foreground">
                Showing up to 20 jobs per status.
              </p>
            )}
          </section>
          <dl className="text-sm">
            <Detail label="Node.js" value={status.runtime.node} />
            <Detail
              label="Runtime API uptime"
              value={duration(status.runtime.uptime)}
            />
            <Detail
              label="Runtime release"
              value={
                status.runtime.commit?.slice(0, 12) ||
                (status.location === "Local" ? "Local working tree" : "Unknown")
              }
            />
            <Detail
              label="Desktop"
              value={
                import.meta.env.VITE_RELEASE_SHA?.slice(0, 12) ||
                (import.meta.env.DEV ? "Local development" : "Unknown")
              }
            />
          </dl>
          <p className="text-xs text-muted-foreground">
            Updated {new Date(status.sampledAt).toLocaleTimeString()}. Refresh
            reads the current state; it never starts a stopped workspace.
          </p>
        </>
      )}
    </div>
  );
}
