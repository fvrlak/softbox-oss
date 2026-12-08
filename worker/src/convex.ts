import { machineToken } from "./machines/credential";
import type { ExecutionChoice } from "./shared/machineProtocol";
import { RUNNER_PROTOCOL } from "./shared/machineProtocol";
import type { ActivityWrite } from "./activityRecorder";
import { ConvexHttpClient } from "convex/browser";
import type { BoxPolicy, BoxStatus } from "./boxes";
import type { WorkerConfig } from "./config";
import type { SourceFile } from "./filesystem";
import { convexApi } from "./shared/convexApi";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

export const jobExecution = new AsyncLocalStorage<{
  claimId: string;
  jobId: string;
  signal: AbortSignal;
}>();

export type JobRecord = {
  nativeSource?: import("./shared/codexTerminal").NativeSource;
  candidateVersionNumber?: number;
  claimId?: string;
  leaseExpiresAt?: number;
  workspaceId?: string;
  machineId?: string;
  execution?: ExecutionChoice;
  iconOnly?: boolean;
  _id: string;
  appId: string;
  boxId?: string | null;
  prompt: string;
  status: "pending" | "running" | "failed" | "completed";
  submittedAt: number;
  claimedAt?: number;
  baseVersionId?: string;
  buildError?: string;
  failureStage?: string;
  failureClassification?: "infra_transient" | "code_app" | "unknown";
  pipelineRunId?: string;
  recoveryMode?: "stage_retry" | "repair_with_agent";
  recoveryParentJobId?: string;
  recoveryAttempt?: number;
  autoRecoveryTriggered?: boolean;
  autoRecoveryJobId?: string;
  agentResult?: {
    summary: string;
    changed_files: string[];
    notes?: string;
  };
};

export type AppConfigRecord = {
  appId: string;
  slug?: string;
  name: string;
  codexThreadId?: string | null;
  box?: BoxRecord | null;
  boxes?: BoxRecord[];
  primaryBox?: BoxRecord | null;
};

export type AppRecord = {
  appId: string;
  slug?: string;
  name: string;
  description?: string | null;
  iconAssetPath?: string | null;
  templateSourceStatus?: "unknown" | "available" | "missing";
  templateSourcePath?: string | null;
  templateSourceMessage?: string | null;
  box?: BoxRecord | null;
  boxes?: BoxRecord[];
  primaryBox?: BoxRecord | null;
  boxCount?: number;
};

export type BoxRecord = {
  boxId: string;
  subjectId: string;
  subjectKind: string;
  appId: string | null;
  engine: string;
  agentId: string | null;
  targetPath: string | null;
  workspacePath: string | null;
  sessionId: string | null;
  sessionKeyGeneration: number;
  provider: string | null;
  model: string | null;
  status: BoxStatus;
  policy: BoxPolicy;
  lastRunAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
};

export type ArtifactPurgeTaskRecord = {
  _id: string;
  appId: string;
  requestedAt: number;
  updatedAt: number;
  lastError?: string | null;
};

export type SeedAppStateRecord = {
  existingApp: boolean;
  purgeQueued: boolean;
  counts: {
    jobs: number;
    activeJobs: number;
    pipelineRuns: number;
    pipelineStages: number;
    runtimeErrors: number;
    versions: number;
    appFiles: number;
  };
};

export class ConvexRuntimeClient {
  private readonly client: ConvexHttpClient;

  constructor(config: WorkerConfig) {
    const client = new ConvexHttpClient(config.convexUrl, {
      logger: false,
      fetch: (url, init) =>
        fetch(url, { ...init, signal: AbortSignal.timeout(10000) }),
    });
    this.client = new Proxy(client, {
      get(target, property) {
        if (property === "query" || property === "mutation")
          return (reference: any, args: any) =>
            (target[property] as any).call(target, reference, {
              ...args,
              ...(machineToken(config.convexUrl)
                ? {
                    _runtimeToken: machineToken(config.convexUrl),
                    _protocolVersion: RUNNER_PROTOCOL,
                  }
                : {}),
              ...(jobExecution.getStore()
                ? {
                    _claimId: jobExecution.getStore()!.claimId,
                    _claimJobId: jobExecution.getStore()!.jobId,
                  }
                : {}),
            });
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  async getJob(jobId: string): Promise<JobRecord | null> {
    return await this.client.query(convexApi.getJob as any, { jobId });
  }

  async getPendingJob(appId: string): Promise<JobRecord | null> {
    return await this.client.query(convexApi.getPendingJob as any, { appId });
  }

  async getNextPendingJob(editingApps: string[] = []): Promise<JobRecord | null> {
    return await this.client.query(convexApi.getNextPendingJob as any, { editingApps });
  }

  async listStaleRunningJobs(staleBefore: number): Promise<JobRecord[]> {
    return await this.client.query(convexApi.listStaleRunningJobs as any, {
      staleBefore,
    });
  }

  async reconcileInterruptedJob(jobId: string) {
    return this.client.mutation("apps:reconcileInterruptedJobs" as any, {
      jobId,
    });
  }

  async getAppConfig(
    appId: string,
    boxId?: string | null,
  ): Promise<AppConfigRecord | null> {
    return await this.client.query(convexApi.getAppConfig as any, {
      appId,
      boxId: boxId ?? null,
    });
  }

  async listApps(): Promise<AppRecord[]> {
    return await this.client.query(convexApi.listApps as any, {});
  }

  async listBoxes(): Promise<BoxRecord[]> {
    return await this.client.query(convexApi.listBoxes as any, {});
  }

  async getNextArtifactPurgeTask(): Promise<ArtifactPurgeTaskRecord | null> {
    return await this.client.query(
      convexApi.getNextArtifactPurgeTask as any,
      {},
    );
  }

  async inspectSeedAppState(appId: string): Promise<SeedAppStateRecord> {
    return await this.client.query(convexApi.inspectSeedAppState as any, {
      appId,
    });
  }

  async resetSeedAppState(appId: string): Promise<void> {
    await this.client.mutation(convexApi.resetSeedAppState as any, { appId });
  }

  async hasActiveJobsForApp(appId: string): Promise<boolean> {
    return await this.client.query(convexApi.hasActiveJobsForApp as any, {
      appId,
    });
  }

  async finalizeDeletedAppData(appId: string): Promise<void> {
    await this.client.mutation(convexApi.finalizeDeletedAppData as any, {
      appId,
    });
  }

  async completeArtifactPurgeTask(taskId: string): Promise<void> {
    await this.client.mutation(convexApi.completeArtifactPurgeTask as any, {
      taskId,
    });
  }

  async recordArtifactPurgeFailure(args: {
    taskId: string;
    error: string;
  }): Promise<void> {
    await this.client.mutation(
      convexApi.recordArtifactPurgeFailure as any,
      args,
    );
  }

  async setAppCodexThread(args: {
    appId: string;
    threadId: string | null;
  }): Promise<void> {
    await this.client.mutation(convexApi.setAppCodexThread as any, args);
  }

  async enqueueFailureRecoveryJob(args: {
    appId: string;
    failedJobId: string;
    prompt: string;
    recoveryMode: "stage_retry" | "repair_with_agent";
    sourceStage: string;
    failureClassification: "infra_transient" | "code_app" | "unknown";
  }): Promise<string | null> {
    return await this.client.mutation(
      convexApi.enqueueFailureRecoveryJob as any,
      args,
    );
  }

  async upsertBox(args: {
    boxId: string;
    subjectId: string;
    subjectKind: string;
    appId?: string | null;
    engine: string;
    agentId?: string | null;
    targetPath?: string | null;
    workspacePath?: string | null;
    sessionId?: string | null;
    sessionKeyGeneration?: number;
    provider?: string | null;
    model: string | null;
    status: BoxStatus;
    policy: BoxPolicy;
    lastRunAt?: number | null;
    lastError?: string | null;
  }): Promise<void> {
    await this.client.mutation(convexApi.upsertBox as any, args);
  }

  async createBox(args: {
    appId: string;
    scope: string;
    sourceBoxId?: string | null;
    role?: string | null;
    instructions?: string | null;
  }): Promise<void> {
    await this.client.mutation(convexApi.createBox as any, args);
  }

  async deleteBox(args: { boxId: string }): Promise<void> {
    await this.client.mutation(convexApi.deleteBox as any, args);
  }

  async resetBoxSession(args: {
    appId: string;
    boxId: string;
  }): Promise<{ reset: boolean }> {
    return await this.client.mutation(convexApi.resetBoxSession as any, args);
  }

  async updateBoxPolicy(args: {
    boxId: string;
    role?: string | null;
    instructions?: string | null;
    readOnly?: boolean;
    proposalOnly?: boolean;
    canPromote?: boolean;
  }): Promise<void> {
    await this.client.mutation(convexApi.updateBoxPolicy as any, args);
  }

  async setAppTemplateSourceStatus(args: {
    appId: string;
    status: "unknown" | "available" | "missing";
    path: string | null;
    message: string | null;
  }): Promise<void> {
    await this.client.mutation(
      convexApi.setAppTemplateSourceStatus as any,
      args,
    );
  }

  async markJobRunning(jobId: string): Promise<JobRecord | null> {
    return await this.client.mutation(convexApi.markJobRunning as any, {
      jobId,
      claimId: randomUUID(),
    });
  }

  async withLease<T>(job: JobRecord, work: () => Promise<T>): Promise<T> {
    if (!job.claimId) return work();
    const controller = new AbortController();
    return jobExecution.run(
      { claimId: job.claimId, jobId: job._id, signal: controller.signal },
      async () => {
        let renewing = false,
          finished = false;
        let deadline = setTimeout(
          () => controller.abort(new Error("Job lease expired")),
          Math.max(0, (job.leaseExpiresAt ?? Date.now()) - Date.now()),
        );
        const timer = setInterval(async () => {
          if (renewing || controller.signal.aborted) return;
          renewing = true;
          try {
            const expiresAt = await this.client.mutation(
              "apps:renewJobLease" as any,
              { jobId: job._id },
            );
            if (finished) return;
            clearTimeout(deadline);
            deadline = setTimeout(
              () => controller.abort(new Error("Job lease expired")),
              Math.max(0, expiresAt - Date.now()),
            );
          } catch {
            controller.abort(new Error("Job lease lost; edit interrupted"));
          } finally {
            renewing = false;
          }
        }, 15_000);
        try {
          return await work();
        } finally {
          finished = true;
          clearInterval(timer);
          clearTimeout(deadline);
        }
      },
    );
  }

  async listAppFiles(appId: string): Promise<SourceFile[]> {
    const files = await this.client.query(convexApi.listAppFiles as any, {
      appId,
    });
    return files.map((file: any) => ({
      path: file.path,
      content: file.content,
    }));
  }

  async getShellState(appId: string, boxId?: string | null): Promise<any> {
    return await this.client.query(convexApi.getShellState as any, {
      appId,
      boxId: boxId ?? null,
    });
  }

  async recordReadyVersion(args: {
    backendDigest?: string;
    appId: string;
    jobId: string;
    manifestUrl: string;
    iconAssetPath?: string | null;
    buildLog: string;
    stateJson: string;
    agentResult?: {
      summary: string;
      changed_files: string[];
      notes?: string;
    };
    files: SourceFile[];
  }): Promise<void> {
    await this.client.mutation(convexApi.recordReadyVersion as any, args);
  }

  async recordAgentActivity(
    runId: string,
    update: ActivityWrite,
  ): Promise<void> {
    await this.client.mutation("agentActivity:record" as any, {
      runId,
      ...update,
    });
  }

  async recordPipelineStage(args: {
    runId: string;
    appId: string;
    key: string;
    status: "running" | "completed" | "failed";
    detail?: string;
  }): Promise<void> {
    await this.client.mutation(convexApi.recordPipelineStage as any, args);
  }

  async recordBuildFailure(args: {
    appId: string;
    jobId: string;
    buildLog: string;
    failureStage?: string;
    failureClassification?: "infra_transient" | "code_app" | "unknown";
    agentResult?: {
      summary: string;
      changed_files: string[];
      notes?: string;
    };
  }): Promise<void> {
    await this.client.mutation(convexApi.recordBuildFailure as any, args);
  }

  async seedApp(args: {
    backendDigest?: string;
    appId: string;
    name: string;
    slug: string;
    description?: string | null;
    iconAssetPath?: string | null;
    files: SourceFile[];
    manifestUrl: string;
    buildLog: string;
    stateJson: string;
  }): Promise<void> {
    await this.client.mutation(convexApi.seedApp as any, args);
  }
}
