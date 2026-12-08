import { RefreshCw } from "lucide-react";
import type { PerformanceSample } from "@shared/performance";
import { Button } from "./components/ui/button";
import { usePerformance } from "./usePerformance";

function bytes(value: number) {
  return value >= 1024 ** 3
    ? `${(value / 1024 ** 3).toFixed(1)} GiB`
    : `${(value / 1024 ** 2).toFixed(0)} MiB`;
}
const percent = (used: number, total: number) =>
  Math.min(100, Math.max(0, (used / total) * 100));
function Chart({
  label,
  history,
  value,
  now,
}: {
  label: string;
  history: PerformanceSample[];
  value: (sample: PerformanceSample) => number;
  now: number;
}) {
  let previous = 0;
  const path = history
    .filter((sample) => Date.parse(sample.sampledAt) >= now - 300000)
    .map((sample) => {
      const time = Date.parse(sample.sampledAt);
      const x = Math.max(0, Math.min(300, (time - now + 300000) / 1000));
      const y = 80 - Math.min(100, Math.max(0, value(sample))) * 0.8;
      const command = !previous || time - previous > 15000 ? "M" : "L";
      previous = time;
      return `${command}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const last = history.at(-1);
  return (
    <svg
      viewBox="0 0 300 80"
      className="h-24 w-full overflow-visible"
      role="img"
      aria-label={`${label} utilization over the last five minutes`}
    >
      {[0, 20, 40, 60, 80].map((y) => (
        <line
          key={y}
          x1="0"
          x2="300"
          y1={y}
          y2={y}
          stroke="currentColor"
          opacity="0.1"
        />
      ))}
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
      {last && Date.parse(last.sampledAt) >= now - 300000 && (
        <circle
          cx={Math.max(
            0,
            Math.min(300, (Date.parse(last.sampledAt) - now + 300000) / 1000),
          )}
          cy={80 - Math.min(100, value(last)) * 0.8}
          r="2.5"
          fill="currentColor"
        />
      )}
    </svg>
  );
}
export function PerformancePanel({ active }: { active: boolean }) {
  const { data, history, error, pending, refresh, unsupported } = usePerformance(active);
  const sample = data?.sample;
  const now = Date.now();
  const delayed = sample && now - Date.parse(sample.sampledAt) > 20000;
  const metrics = sample
    ? [
        {
          label: "CPU",
          used: sample.cpuPercent,
          detail: `${sample.cpuCores} allocated vCPU`,
          value: (s: PerformanceSample) => s.cpuPercent,
          color: "text-cyan-400",
        },
        {
          label: "Memory",
          used: percent(sample.memoryUsed, sample.memoryTotal),
          detail: `${bytes(sample.memoryUsed)} / ${bytes(sample.memoryTotal)}`,
          value: (s: PerformanceSample) => percent(s.memoryUsed, s.memoryTotal),
          color: "text-violet-400",
        },
        {
          label: "Disk space",
          used: percent(sample.diskUsed, sample.diskTotal),
          detail: `${bytes(sample.diskUsed)} / ${bytes(sample.diskTotal)}`,
          value: (s: PerformanceSample) => percent(s.diskUsed, s.diskTotal),
          color: "text-emerald-400",
        },
      ]
    : [];
  return (
    <section className="space-y-4" aria-label="Machine performance">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-medium">Performance</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Your Daytona machine · updates every 5 seconds while visible
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={pending || unsupported}
          onClick={() => void refresh()}
          aria-label="Refresh performance"
        >
          <RefreshCw className={pending ? "animate-spin" : ""} />
        </Button>
      </div>
      {pending && !sample && (
        <p role="status" className="text-sm text-muted-foreground">
          Reading live metrics…
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm">
          {error}
          {sample && " Showing the last successful reading."}
        </p>
      )}
      {sample && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {metrics.map((metric) => (
              <article
                key={metric.label}
                className="min-w-0 rounded-xl border border-border bg-muted/30 p-4"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h4 className="text-sm font-medium">{metric.label}</h4>
                  <span
                    className={`text-xl font-semibold tabular-nums ${metric.color}`}
                  >
                    {Math.round(metric.used)}%
                  </span>
                </div>
                <p className="mb-5 mt-1 text-xs tabular-nums text-muted-foreground">
                  {metric.detail}
                </p>
                <div className={metric.color}>
                  <Chart
                    label={metric.label}
                    history={history}
                    value={metric.value}
                    now={now}
                  />
                </div>
                <div className="mt-2 flex justify-between text-[10px] text-muted-foreground">
                  <span>5 min ago</span>
                  <span>Now · 0–100%</span>
                </div>
              </article>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {delayed
              ? "Delayed sample"
              : error
                ? "Last successful sample"
                : "Latest sample"}
            : {new Date(sample.sampledAt).toLocaleTimeString()}. Reported memory
            cache: {bytes(sample.memoryCache)}. Disk shows space used, not disk
            speed.
          </p>
          {(sample.cpuPercent >= 85 ||
            percent(sample.memoryUsed, sample.memoryTotal) >= 90 ||
            percent(sample.diskUsed, sample.diskTotal) >= 90) && (
            <p className="rounded-lg bg-amber-500/10 p-3 text-sm">
              {sample.cpuPercent >= 85 &&
                "CPU usage is high. Builds and agent tools may compete for processing time. "}
              {percent(sample.memoryUsed, sample.memoryTotal) >= 90 &&
                "Memory is nearly full. "}
              {percent(sample.diskUsed, sample.diskTotal) >= 90 &&
                "Disk space is nearly full. "}
            </p>
          )}
          <div className="rounded-xl border border-border p-4">
            <h4 className="text-sm font-medium">Background work</h4>
            {data.jobs === null ? (
              <p className="mt-2 text-sm text-muted-foreground">
                Job activity is unavailable.
              </p>
            ) : data.jobs.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">
                No queued or running harness jobs.
              </p>
            ) : (
              <>
                <p className="mt-2 text-sm text-muted-foreground">
                  {data.jobs.filter((job) => job.status === "running").length}{" "}
                  running ·{" "}
                  {data.jobs.filter((job) => job.status === "pending").length}{" "}
                  queued{data.jobsTruncated ? " (partial list)" : ""}
                </p>
                <ul className="mt-3 space-y-2 text-xs">
                  {data.jobs.map((job) => (
                    <li key={job.id} className="flex justify-between gap-3">
                      <span className="truncate">{job.appId}</span>
                      <span className="capitalize text-muted-foreground">
                        {job.status}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        These readings cover the hosted machine. App rendering also uses your
        browser, so lag can happen even when this machine is quiet. History
        collects while this panel is open.
      </p>
    </section>
  );
}
