import { writeFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { Queue, Worker } from "bullmq";
import type { Job } from "bullmq";
import "./loadEnv";
import { loadWorkerConfig } from "./config";
import type { WorkerConfig } from "./config";
import { LiveAppBundler } from "./build";
import { ConvexRuntimeClient } from "./convex";
import {
  processPendingArtifactPurgeTask,
  processJobById,
  pollPendingJob,
  reclaimStaleRunningJobs,
  syncAppTemplateSourceStatuses,
} from "./jobs";
import { R2Uploader } from "./r2";
import { isJobInFlight, queueJobId } from "./jobOwnership";

function parseRedisTarget(
  redisUrl: string,
): { host: string; port: number } | null {
  try {
    const parsed = new URL(redisUrl);
    return {
      host: parsed.hostname || "127.0.0.1",
      port: parsed.port ? Number(parsed.port) : 6379,
    };
  } catch {
    return null;
  }
}

function isLocalRedisTarget(redisUrl: string): boolean {
  const target = parseRedisTarget(redisUrl);
  if (!target) {
    return false;
  }
  return (
    target.host === "127.0.0.1" ||
    target.host === "localhost" ||
    target.host === "::1"
  );
}

function isRedisConnectionRefused(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("ECONNREFUSED");
}

function logRedisConnectionHelpOnce(
  config: WorkerConfig,
  error: unknown,
  state: { shown: boolean },
): boolean {
  if (!isRedisConnectionRefused(error)) {
    return false;
  }

  if (state.shown) {
    return true;
  }

  state.shown = true;

  if (isLocalRedisTarget(config.redisUrl)) {
    console.error(
      "[worker] REDIS IS NOT STARTED. START WITH FOLLOWING COMMAND: docker compose up -d redis",
    );
    return true;
  }

  console.error(
    `[worker] Redis is not reachable at ${config.redisUrl}. Check REDIS_URL or start that Redis instance.`,
  );
  return true;
}

async function enqueuePendingJob(
  config: WorkerConfig,
  queue: Queue,
  pendingJobId: string,
): Promise<void> {
  const jobId = queueJobId(pendingJobId);
  const existing = await queue.getJob(jobId);
  if (existing) {
    const existingState = await existing.getState();
    if (existingState === "completed" || existingState === "failed") {
      await existing.remove();
    } else {
      return;
    }
  }

  await queue.add(
    "process-job",
    { jobId: pendingJobId },
    {
      jobId,
      attempts: config.queueAttempts,
      backoff: {
        type: "fixed",
        delay: config.queueBackoffMs,
      },
      removeOnComplete: true,
      removeOnFail: false,
    },
  );
}

async function shutdown({
  queue,
  worker,
  bundler,
}: {
  queue: Queue;
  worker: Worker;
  bundler: LiveAppBundler;
}) {
  await worker.close();
  await queue.close();
  await bundler.dispose();
}

async function main(): Promise<void> {
  const config = loadWorkerConfig();

  console.log(
    `[worker] ready for multi-app processing with agent command '${config.agentCommand}', model ${config.agentModel ?? "default"}, project root '${config.projectRoot}', no fixed agent execution timeout`,
  );

  const convex = new ConvexRuntimeClient(config);
  const bundler = new LiveAppBundler(config);
  const uploader = new R2Uploader(config);
  const redisHelpState = { shown: false };

  const queue = new Queue(config.queueName, {
    connection: {
      url: config.redisUrl,
    },
  });

  const activeJobIds = new Set<string>();
  const worker = new Worker(
    config.queueName,
    async (job: Job<{ jobId: string }>) => {
      const jobId = typeof job.data?.jobId === "string" ? job.data.jobId : null;
      if (!jobId) {
        return;
      }

      activeJobIds.add(jobId);
      try {
        const startedAt = Date.now();
        const started = await processJobById(
          config,
          convex,
          bundler,
          uploader,
          jobId,
        );
        if (!started) {
          console.log(
            `[worker] queue job ${job.id} skipped for job ${jobId} (already claimed)`,
          );
          return;
        }
        console.log(
          `[worker] queue job ${job.id} completed for job ${jobId} in ${Date.now() - startedAt}ms`,
        );
      } catch (error) {
        console.error(
          `[worker] queue job ${job.id} crashed for job ${jobId}`,
          error instanceof Error ? error.message : String(error),
        );
        const currentJob = await convex.getJob(jobId).catch(() => null);
        if (!currentJob?.claimId) await convex.recordBuildFailure({
          appId: currentJob?.appId ?? config.appId,
          jobId,
          buildLog:
            error instanceof Error
              ? `Queue worker crashed during processing: ${error.stack ?? error.message}`
              : `Queue worker crashed during processing: ${String(error)}`,
        });
        throw error;
      } finally {
        activeJobIds.delete(jobId);
      }
    },
    {
      connection: {
        url: config.redisUrl,
      },
      concurrency: config.queueConcurrency,
      autorun: true,
    },
  );

  worker.on("failed", (job: Job | undefined, error: Error) => {
    if (logRedisConnectionHelpOnce(config, error, redisHelpState)) {
      return;
    }
    console.error(
      `[worker] queue job ${job?.id} failed`,
      error instanceof Error ? error.message : String(error),
    );
  });

  worker.on("error", (error: Error) => {
    if (logRedisConnectionHelpOnce(config, error, redisHelpState)) {
      return;
    }
    console.error(
      "[worker] bullmq error",
      error instanceof Error ? error.message : String(error),
    );
  });

  queue.on("error", (error: Error) => {
    if (logRedisConnectionHelpOnce(config, error, redisHelpState)) {
      return;
    }
    console.error(
      "[worker] queue connection error",
      error instanceof Error ? error.message : String(error),
    );
  });

  let isPolling = false;
  let shuttingDown = false;
  const pollAndQueue = async () => {
    if (isPolling || shuttingDown) {
      return;
    }
    isPolling = true;
    try {
      await processPendingArtifactPurgeTask(convex, uploader);
      await syncAppTemplateSourceStatuses(config, convex);
      await reclaimStaleRunningJobs(config, convex, (jobId) =>
        isJobInFlight(jobId, activeJobIds, queue),
      );
      const pendingJobId = await pollPendingJob(convex);
      if (!pendingJobId) {
        return;
      }

      await enqueuePendingJob(config, queue, pendingJobId);
    } catch (error) {
      if (logRedisConnectionHelpOnce(config, error, redisHelpState)) {
        return;
      }
      console.error(
        "[worker] polling cycle failed",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      isPolling = false;
    }
  };

  const pollHandle = setInterval(() => {
    void pollAndQueue();
  }, config.pollIntervalMs);
  await pollAndQueue();
  await worker.waitUntilReady();
  const statusFile = process.env.SOFTBOX_WORKER_STATUS_FILE || (process.env.SOFTBOX_LOCAL_DEV === "1" ? resolve(".softbox/dev/worker-status.json") : undefined);
  const writeStatus = () => statusFile ? writeFile(statusFile, JSON.stringify({
    pid: process.pid, updatedAt: Date.now(), running: worker.isRunning(),
  }), { mode: 0o600 }).catch(() => {}) : Promise.resolve();
  await writeStatus();
  const statusTimer = setInterval(() => void writeStatus(), 5000);
  if (process.env.SOFTBOX_WORKER_READY_FILE)
    await writeFile(
      process.env.SOFTBOX_WORKER_READY_FILE,
      String(process.pid),
      { mode: 0o600 },
    );

  const shutdownIfRunning = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(pollHandle);
    while (isPolling) await new Promise(resolve => setTimeout(resolve, 50));
    await shutdown({ queue, worker, bundler });
    clearInterval(statusTimer);
    if (statusFile) await unlink(statusFile).catch(() => {});
    process.exit(0);
  };

  process.on("SIGINT", shutdownIfRunning);
  process.on("SIGTERM", shutdownIfRunning);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
