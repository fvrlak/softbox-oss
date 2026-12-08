import { machineToken } from "../machines/credential";
import * as os from "node:os";
import { resolve } from "node:path";
import { readFile, statfs } from "node:fs/promises";
import { Queue } from "bullmq";
import { ConvexHttpClient } from "convex/browser";
import { workspaceRoot } from "../roots";
import type { ServiceStatus, SystemStatus } from "../shared/systemStatus";

export async function workerStatus(
  file: string | undefined,
): Promise<ServiceStatus> {
  if (!file) return "unknown";
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    if (
      !Number.isInteger(value.pid) ||
      value.pid < 1 ||
      !Number.isFinite(value.updatedAt) ||
      Date.now() - value.updatedAt > 15_000 ||
      value.updatedAt > Date.now() + 1000
    )
      return "unavailable";
    process.kill(value.pid, 0);
    return value.running === true ? "running" : "unavailable";
  } catch {
    return "unavailable";
  }
}

async function queueStatus() {
  const queue = new Queue(process.env.BULLMQ_QUEUE_NAME || "softbox-jobs", {
    connection: {
      url: process.env.REDIS_URL || "redis://127.0.0.1:6379",
      connectTimeout: 1500,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    },
  });
  queue.on("error", () => {});
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      queue
        .getJobCounts("active", "waiting", "delayed", "failed")
        .then((counts) => ({
          active: counts.active ?? 0,
          waiting: counts.waiting ?? 0,
          delayed: counts.delayed ?? 0,
          failed: counts.failed ?? 0,
        })),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Queue timeout")), 2000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer!);
    await queue.disconnect().catch(() => {});
  }
}

export async function readSystemStatus(): Promise<SystemStatus> {
  const [queue, worker, storage, backend, disk] = await Promise.all([
    queueStatus(),
    workerStatus(
      process.env.SOFTBOX_WORKER_STATUS_FILE ||
        (process.env.SOFTBOX_LOCAL_DEV === "1"
          ? resolve(".softbox/dev/worker-status.json")
          : undefined),
    ),
    (async () => {
      if (
        process.env.ARTIFACT_STORAGE_PROVIDER !== "minio" ||
        !process.env.MINIO_S3_API
      )
        return "unknown" as const;
      try {
        const origin = new URL(process.env.MINIO_S3_API).origin;
        return (
          await fetch(`${origin}/minio/health/live`, {
            signal: AbortSignal.timeout(2000),
          })
        ).ok
          ? ("running" as const)
          : ("unavailable" as const);
      } catch {
        return "unavailable" as const;
      }
    })(),
    (async () => {
      if (!process.env.CONVEX_URL) return null;
      try {
        const client = new ConvexHttpClient(process.env.CONVEX_URL, {
          logger: false,
          fetch: (input, init) =>
            fetch(input, { ...init, signal: AbortSignal.timeout(3000) }),
        });
        return (await client.query(
          "system:status" as any,
          machineToken()
            ? { _runtimeToken: machineToken() }
            : {},
        )) as { jobs: NonNullable<SystemStatus["jobs"]>; truncated: boolean };
      } catch {
        return null;
      }
    })(),
    statfs(workspaceRoot())
      .then((value) => ({
        total: value.blocks * value.bsize,
        available: value.bavail * value.bsize,
      }))
      .catch(() => null),
  ]);
  const cpus = os.cpus();
  const memoryTotal = os.totalmem();
  const memoryLimit = process.constrainedMemory();
  return {
    sampledAt: new Date().toISOString(),
    environment: process.env.SOFTBOX_ENVIRONMENT || "development",
    location: "Local",
    machine: {
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      architecture: os.arch(),
      cpuModel: cpus[0]?.model || "Unknown",
      cpuCores: os.availableParallelism(),
      loadAverage: os.loadavg(),
      memoryTotal,
      memoryFree: os.freemem(),
      memoryLimit:
        memoryLimit > 0 && memoryLimit < memoryTotal ? memoryLimit : null,
      disk,
      uptime: os.uptime(),
    },
    runtime: {
      node: process.version,
      uptime: process.uptime(),
      memory: process.memoryUsage().rss,
      commit: process.env.SOFTBOX_RELEASE_SHA || null,
      sandboxId: null,
    },
    services: {
      api: "running",
      worker,
      redis: queue ? "running" : "unavailable",
      storage,
      convex: backend ? "running" : "unavailable",
    },
    queue,
    jobs: backend?.jobs ?? null,
    jobsTruncated: backend?.truncated ?? false,
  };
}
