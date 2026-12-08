import type { SandboxMetrics } from "@daytona/sdk";
import { performanceSampleSchema } from "../shared/performance.js";

export function performanceSample(metrics: SandboxMetrics) {
  return performanceSampleSchema.parse({
    sampledAt: metrics.timestamp.toISOString(),
    cpuPercent: metrics.cpuUsedPct,
    cpuCores: metrics.cpuCount,
    memoryUsed: metrics.memUsed,
    memoryTotal: metrics.memTotal,
    memoryCache: metrics.memCache,
    diskUsed: metrics.diskUsed,
    diskTotal: metrics.diskTotal,
  });
}
