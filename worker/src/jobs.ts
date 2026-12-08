import { jobExecution } from "./convex";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { ExecutionChoice } from "./shared/machineProtocol";
import { createActivityRecorder } from "./activityRecorder";
import { workspaceRoot } from "./roots";
import { HarnessError } from "./harnesses/types";
import type { LiveAppState } from "./shared/liveApp";
import type { WorkerConfig } from "./config";
import { ensureAppDependencies } from "./appDependencies";
import {
  type AgentCliConfig,
  countSourceBytes,
  formatAgentObservation,
  rewriteLiveAppFiles,
  selectLikelyTargetFiles,
} from "./agent";
import { manifestKeyForVersion } from "./artifacts";
import { buildAppIconArtifact } from "./appIcon";
import {
  type BoxEngineContext,
  buildFailedBoxRunUpdate,
  buildSuccessfulBoxRunUpdate,
  persistBoxRunUpdate,
  resolveBoxEngineContext,
} from "./boxEngines";
import { LiveAppBundler } from "./build";
import { ConvexRuntimeClient } from "./convex";
import {
  buildRepairPrompt,
  classifyFailure,
  type FailureStage,
} from "./failureRecovery";
import { readLiveAppFiles } from "./filesystem";
import { liveAppStateSchema } from "./shared/liveApp";
import type { R2Uploader } from "./r2";
import {
  getWrappedAppLabel,
  inspectWrappedAppSource,
  resolveWrappedAppRoot,
} from "./templates";

function parseState(stateJson: string | null): LiveAppState | null {
  if (!stateJson) return null;
  try {
    return liveAppStateSchema.parse(JSON.parse(stateJson));
  } catch {
    return null;
  }
}

function currentVersionNumber(shellState: any): number {
  return (
    shellState?.latestVersionNumber ??
    shellState?.activeVersion?.versionNumber ??
    0
  );
}

function summarizePrompt(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  return singleLine.length > 80 ? `${singleLine.slice(0, 77)}...` : singleLine;
}

function logJob(jobId: string, message: string): void {
  console.log(`[worker][job ${jobId}] ${message}`);
}

function buildStageRetryDetail(stage: string): string {
  return `Reused the failed workspace candidate and skipped the agent before retrying from ${stage}.`;
}

function buildAgentTranscript(messages: string[]): string | undefined {
  if (messages.length === 0) {
    return undefined;
  }
  return messages.join("\n");
}

function normalizeAgentSummary(
  summary: string | null | undefined,
): string | undefined {
  const normalized = summary?.trim();
  return normalized ? normalized : undefined;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildRewriteAgentConfig(args: {
  config: WorkerConfig;
  appId: string;
  selectedBoxId: string | null;
  liveAppRoot: string;
  liveAppLabel: string;
  boxEngineContext: ReturnType<typeof resolveBoxEngineContext>;
  execution?: ExecutionChoice;
}): AgentCliConfig {
  return {
    harness: args.execution?.harness ?? "codex",
    appId: args.appId,
    boxId: args.boxEngineContext?.boxId ?? args.selectedBoxId,
    command: args.config.agentCommand,
    model: args.execution?.model ?? args.boxEngineContext?.model ?? args.config.agentModel,
    connectionRevision: args.execution?.connectionRevision,
    projectRoot: workspaceRoot(args.config.projectRoot),
    liveAppRoot: args.liveAppRoot,
    liveAppLabel: args.liveAppLabel,
  };
}

export async function reclaimStaleRunningJobs(
  config: WorkerConfig,
  convex: ConvexRuntimeClient,
  isJobInFlight: (jobId: string) => Promise<boolean>,
): Promise<void> {
  const staleJobs = await convex.listStaleRunningJobs(
    Date.now() - config.staleJobTimeoutMs,
  );
  for (const staleJob of staleJobs) {
    // Age only identifies candidates. A live/queued worker still owns the job.
    if (await isJobInFlight(staleJob._id)) continue;
    if (staleJob.claimId) {
      await convex.reconcileInterruptedJob(staleJob._id);
      continue;
    }
    logJob(
      staleJob._id,
      `marking abandoned job for app '${staleJob.appId}' as failed after ${config.staleJobTimeoutMs}ms`,
    );
    await convex.recordBuildFailure({
      appId: staleJob.appId,
      jobId: staleJob._id,
      buildLog: `Job has no active or queued worker after ${config.staleJobTimeoutMs}ms and was reclaimed.`,
    });
  }
}

export async function pollPendingJob(
  convex: ConvexRuntimeClient,
): Promise<string | null> {
  const pendingJob = await convex.getNextPendingJob();
  return pendingJob?._id ?? null;
}

export async function syncAppTemplateSourceStatuses(
  config: WorkerConfig,
  convex: ConvexRuntimeClient,
): Promise<void> {
  const apps = await convex.listApps();
  for (const app of apps) {
    const nextStatus = await inspectWrappedAppSource(
      config.projectRoot,
      app.appId,
    );
    if (
      (app.templateSourceStatus ?? "unknown") === nextStatus.status &&
      (app.templateSourcePath ?? null) === nextStatus.path &&
      (app.templateSourceMessage ?? null) === nextStatus.message
    ) {
      continue;
    }

    await convex.setAppTemplateSourceStatus({
      appId: app.appId,
      status: nextStatus.status,
      path: nextStatus.path,
      message: nextStatus.message,
    });
  }
}

export async function processPendingArtifactPurgeTask(
  convex: ConvexRuntimeClient,
  uploader: R2Uploader,
): Promise<boolean> {
  const task = await convex.getNextArtifactPurgeTask();
  if (!task) {
    return false;
  }

  try {
    const hasActiveJobs = await convex.hasActiveJobsForApp(task.appId);
    if (hasActiveJobs) {
      return false;
    }

    const summary = await uploader.deleteAppArtifacts(task.appId);
    await convex.finalizeDeletedAppData(task.appId);
    console.log(
      `[worker][purge ${task._id}] deleted ${summary.deleted} artifact(s) for app '${task.appId}'`,
    );
    await convex.completeArtifactPurgeTask(task._id);
  } catch (error) {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error(
      `[worker][purge ${task._id}] failed for app '${task.appId}'`,
      message,
    );
    await convex.recordArtifactPurgeFailure({
      taskId: task._id,
      error: message,
    });
  }

  return true;
}

export async function processJobById(
  config: WorkerConfig,
  convex: ConvexRuntimeClient,
  bundler: LiveAppBundler,
  uploader: Pick<R2Uploader, "uploadArtifacts">,
  jobId: string,
): Promise<boolean> {
  const runningJob = await convex.markJobRunning(jobId);
  if (!runningJob) {
    return false;
  }

  const work = () => processClaimedJob(config, convex, bundler, uploader, runningJob);
  return typeof convex.withLease === "function" ? convex.withLease(runningJob, work) : work();
}

async function processClaimedJob(
  config: WorkerConfig, convex: ConvexRuntimeClient, bundler: LiveAppBundler,
  uploader: Pick<R2Uploader, "uploadArtifacts">, runningJob: import("./convex").JobRecord,
): Promise<boolean> {
  const appId = runningJob.appId;
  const selectedBoxId = runningJob.boxId ?? null;
  const usesCodexThread = (runningJob.execution?.harness ?? "codex") === "codex";
  const startedAt = Date.now();
  let nativeBuildRoot: string | undefined;
  const assertAppStillExists = async () => {
    jobExecution.getStore()?.signal.throwIfAborted();
    const appConfig = await convex.getAppConfig(appId, selectedBoxId);
    if (!appConfig) {
      throw new Error(`App '${appId}' was deleted during processing.`);
    }
    return appConfig;
  };

  let agentResult:
    | {
        summary: string;
        changed_files: string[];
        notes?: string;
      }
    | undefined;
  let boxEngineContext: ReturnType<typeof resolveBoxEngineContext> = null;
  const agentProgressMessages: string[] = [];
  const activityRecorder = createActivityRecorder(async update => {
    if (runningJob.pipelineRunId) await convex.recordAgentActivity(runningJob.pipelineRunId, update);
  });
  let activeStage: FailureStage = "agent";
  let latestAgentStageDetail: string | null = null;
  let agentStageUpdateChain: Promise<void> = Promise.resolve();
  const recordAgentStageDetail = (
    status: "running" | "completed" | "failed",
    detail?: string,
  ) => {
    if (!runningJob.pipelineRunId || !detail) {
      return;
    }
    if (status === "running" && detail === latestAgentStageDetail) {
      return;
    }
    if (status === "running") {
      latestAgentStageDetail = detail;
    }
    agentStageUpdateChain = agentStageUpdateChain
      .catch(() => undefined)
      .then(async () => {
        await convex.recordPipelineStage({
          runId: runningJob.pipelineRunId!,
          appId,
          key: "agent",
          status,
          detail,
        });
      })
      // Progress is best-effort while disconnected. Handle rejection when it
      // occurs, rather than waiting for the next update/flush to attach a catch.
      .catch(() => undefined);
  };
  let progressTimer: ReturnType<typeof setTimeout> | undefined;
  const publishProgress = () => {
    progressTimer = undefined;
    recordAgentStageDetail("running", buildAgentTranscript(agentProgressMessages));
  };
  const flushAgentStageUpdates = async () => {
    if (progressTimer) {
      clearTimeout(progressTimer);
      publishProgress();
    }
    await agentStageUpdateChain.catch(() => undefined);
  };
  const progressIds: (string | undefined)[] = [];
  const pushAgentProgress = (message: string, itemId?: string) => {
    const normalized = message.trim();
    if (!normalized) return;
    const index = itemId ? progressIds.indexOf(itemId) : -1;
    if (index >= 0) {
      if (agentProgressMessages[index] === normalized) return;
      agentProgressMessages[index] = normalized;
    } else {
      if (agentProgressMessages.length >= 24) {
        agentProgressMessages.shift();
        progressIds.shift();
      }
      agentProgressMessages.push(normalized);
      progressIds.push(itemId);
    }
    // Coalesce partial item updates instead of writing every event to Convex.
    if (!progressTimer) progressTimer = setTimeout(publishProgress, 250);
  };

  try {
    if (runningJob.execution) {
      if (process.env.SOFTBOX_RUNNER_CONFIG && ["codex", "opencode"].includes(runningJob.execution.harness) && !runningJob.nativeSource)
        throw new Error("This queued request uses the retired custom chat. Open the native terminal to edit the app.");
      if (runningJob.execution.harness !== "codex" && !process.env.SOFTBOX_RUNNER_CONFIG) throw new HarnessError("unavailable");
      // A mutable worker default must never override the model pinned at submission.
      config = { ...config, agentModel: runningJob.execution.model };
    }
    if (runningJob.iconOnly)
      throw new Error(
        "Legacy icon jobs are no longer supported. Create app icons through the OpenAI image service.",
      );
    const shellState = await convex.getShellState(appId, selectedBoxId);
    const appConfig = await assertAppStillExists();
    const selectedPrimaryBoxId = appConfig.primaryBox?.boxId ?? null;
    const shouldUseMirroredAppSession =
      !selectedBoxId || selectedBoxId === selectedPrimaryBoxId;
    const templateSource = await inspectWrappedAppSource(
      config.projectRoot,
      appConfig.appId,
    );
    await convex.setAppTemplateSourceStatus({
      appId,
      status: templateSource.status,
      path: templateSource.path,
      message: templateSource.message,
    });
    if (templateSource.status === "missing") {
      throw new Error(
        templateSource.message ??
          `App '${appId}' is still mountable from a previously built version, but its source app is missing locally.`,
      );
    }
    let liveAppRoot = resolveWrappedAppRoot(
      config.projectRoot,
      appConfig.appId,
    );
    if (runningJob.nativeSource) {
      const { readRunnerConfig } = await import("./runner/config");
      const { prepareCapturedBuild } = await import("./runner/capturedSource");
      liveAppRoot = nativeBuildRoot = await prepareCapturedBuild(await readRunnerConfig(), appId, runningJob.nativeSource);
    }
    const liveAppLabel = getWrappedAppLabel(
      appConfig.appId,
      config.projectRoot,
    );
    const currentFiles = await readLiveAppFiles(liveAppRoot);
    const sourceBytes = countSourceBytes(currentFiles);
    boxEngineContext = resolveBoxEngineContext({
      config,
      appId,
      liveAppRoot,
      appConfig,
      execution: runningJob.execution,
    });
    const primaryTargetFiles = selectLikelyTargetFiles(
      runningJob.prompt,
      currentFiles,
      liveAppLabel,
    );

    logJob(
      runningJob._id,
      `claimed app '${appId}' prompt "${summarizePrompt(runningJob.prompt)}"`,
    );
    logJob(
      runningJob._id,
      `loaded ${currentFiles.length} source file(s) from ${liveAppRoot}`,
    );
    logJob(
      runningJob._id,
      `source snapshot: prompt=${runningJob.prompt.trim().length} chars, editable_files=${currentFiles.length}, source_bytes=${sourceBytes} (workspace files loaded locally for diffing/targeting; not inlined into the agent prompt)`,
    );
    logJob(
      runningJob._id,
      `agent targets: ${primaryTargetFiles.join(", ") || "none inferred"}`,
    );
    await persistBoxRunUpdate(convex, boxEngineContext, {
      status: "running",
      lastRunAt: Date.now(),
      lastError: null,
    });

    let nextFiles = currentFiles;
    if (runningJob.nativeSource || runningJob.recoveryMode === "stage_retry") {
      if (runningJob.nativeSource) agentResult = { summary: runningJob.prompt, changed_files: [], notes: `Captured native ${runningJob.nativeSource.harness === "opencode" ? "OpenCode" : "Codex"} turn ${runningJob.nativeSource.turnId}; model ${runningJob.nativeSource.model}; source ${runningJob.nativeSource.digest}.` };
      if (runningJob.pipelineRunId) {
        await convex.recordPipelineStage({
          runId: runningJob.pipelineRunId,
          appId,
          key: "agent",
          status: "completed",
          detail: runningJob.nativeSource ? "Native harness completed; building its captured source without another AI request." : buildStageRetryDetail(runningJob.failureStage ?? "build"),
        });
        await convex.recordPipelineStage({
          runId: runningJob.pipelineRunId,
          appId,
          key: "build",
          status: "running",
        });
      }
      logJob(
        runningJob._id,
        `skipping agent and retrying from build using the current failed workspace candidate`,
      );
    } else {
      if (runningJob.pipelineRunId) {
        await convex.recordPipelineStage({
          runId: runningJob.pipelineRunId,
          appId,
          key: "agent",
          status: "running",
        });
      }

      logJob(
        runningJob._id,
        `calling agent command '${config.agentCommand}' from ${config.projectRoot} without a fixed execution timeout`,
      );
      const rewriteRequest = {
        prompt: runningJob.prompt,
        files: currentFiles,
        liveAppLabel,
        latestBuildError: shellState?.lastBuildError ?? null,
        latestRuntimeError: shellState?.lastRuntimeError ?? null,
        currentState: parseState(shellState?.currentStateJson ?? null),
        codexThreadId: usesCodexThread
          ? (boxEngineContext?.sessionId ??
            (shouldUseMirroredAppSession
              ? (appConfig.codexThreadId ?? null)
              : null))
          : null,
        boxContext: boxEngineContext
          ? {
              boxId: boxEngineContext.boxId,
              engine: boxEngineContext.engine,
              role: boxEngineContext.policy.role ?? null,
              instructions: boxEngineContext.policy.instructions ?? null,
              readOnly: boxEngineContext.policy.readOnly === true,
              proposalOnly: boxEngineContext.policy.proposalOnly === true,
              canPromote: boxEngineContext.policy.canPromote === true,
            }
          : null,
        primaryTargetFiles,
      };
      const runRewrite = () =>
        rewriteLiveAppFiles(
          buildRewriteAgentConfig({
            config,
            appId,
            selectedBoxId,
            liveAppRoot,
            liveAppLabel,
            boxEngineContext,
            execution: runningJob.execution,
          }),
          rewriteRequest,
          {
            onProgress: pushAgentProgress,
            onActivity: activityRecorder.record,
          },
        );
      const rewrite = await runRewrite();
      await activityRecorder.flush();
      await flushAgentStageUpdates();
      logJob(
        runningJob._id,
        `agent returned ${rewrite.files.length} file write(s) and ${rewrite.deletedPaths.length} file deletion(s)`,
      );
      logJob(
        runningJob._id,
        `agent summary ${JSON.stringify(rewrite.details)}`,
      );
      logJob(
        runningJob._id,
        `agent observation\n${formatAgentObservation(rewrite.observation)}`,
      );
      agentResult = rewrite.details;
      const resolvedSessionId = rewrite.codexThreadId ?? boxEngineContext?.sessionId ?? null;
      const isPrimaryBox =
        !boxEngineContext || boxEngineContext.boxId === selectedPrimaryBoxId;
      if (
        usesCodexThread &&
        rewrite.codexThreadId !== null &&
        rewrite.codexThreadId !== (appConfig.codexThreadId ?? null) &&
        isPrimaryBox
      ) {
        await convex.setAppCodexThread({
          appId,
          threadId: rewrite.codexThreadId,
        });
      }
      if (boxEngineContext) {
        await persistBoxRunUpdate(
          convex,
          boxEngineContext,
          buildSuccessfulBoxRunUpdate({
            context: boxEngineContext,
            observation: rewrite.observation,
            sessionId: resolvedSessionId,
          }),
        );
      }
      if (runningJob.pipelineRunId) {
        const completedAgentDetail =
          normalizeAgentSummary(rewrite.details.notes) ??
          normalizeAgentSummary(rewrite.details.summary);
        await convex.recordPipelineStage({
          runId: runningJob.pipelineRunId,
          appId,
          key: "agent",
          status: "completed",
          detail: completedAgentDetail,
        });
        await convex.recordPipelineStage({
          runId: runningJob.pipelineRunId,
          appId,
          key: "build",
          status: "running",
        });
      }

      nextFiles = rewrite.allFiles;
      logJob(
        runningJob._id,
        `agent changed ${rewrite.files.length + rewrite.deletedPaths.length} file(s) in ${liveAppLabel}/src`,
      );
    }

    await assertAppStillExists();
    const nextVersionNumber = runningJob.candidateVersionNumber ?? currentVersionNumber(shellState) + 1;
    logJob(runningJob._id, `building candidate version v${nextVersionNumber}`);
    activeStage = "build";
    const dependencyBootstrap = await ensureAppDependencies({
      projectRoot: config.projectRoot,
      appRoot: liveAppRoot,
      logger: (message) => logJob(runningJob._id, message),
    });
    if (dependencyBootstrap.installed) {
      logJob(
        runningJob._id,
        `dependency bootstrap completed for ${dependencyBootstrap.relativeAppRoot} via ${dependencyBootstrap.packageManager}`,
      );
    }
    const buildResult = await bundler.buildVersion(
      appId,
      nextVersionNumber,
      liveAppRoot,
    );
    const iconAsset = process.env.SOFTBOX_RUNNER_CONFIG ? null : await buildAppIconArtifact({
      appId,
      projectRoot: config.projectRoot,
      publicDevelopmentUrl: config.publicDevelopmentUrl,
    });
    const artifacts = iconAsset
      ? [...buildResult.artifacts, iconAsset.artifact]
      : buildResult.artifacts;
    if (runningJob.pipelineRunId) {
      await convex.recordPipelineStage({
        runId: runningJob.pipelineRunId,
        appId,
        key: "build",
        status: "completed",
      });
      await convex.recordPipelineStage({
        runId: runningJob.pipelineRunId,
        appId,
        key: "upload",
        status: "running",
      });
    }
    logJob(
      runningJob._id,
      `build produced ${artifacts.length} artifact(s), uploading to ${config.artifactStorageLabel}`,
    );
    await assertAppStillExists();
    activeStage = "upload";
    const uploadSummary = await uploader.uploadArtifacts(artifacts);
    const uploadedBytes = uploadSummary.uploaded.reduce(
      (sum, artifact) => sum + artifact.bytes,
      0,
    );
    const skippedBytes = uploadSummary.skipped.reduce(
      (sum, artifact) => sum + artifact.bytes,
      0,
    );
    logJob(
      runningJob._id,
      `${config.artifactStorageLabel} upload summary: uploaded ${uploadSummary.uploaded.length}/${artifacts.length} artifact(s) (${formatBytes(uploadedBytes)}), skipped ${uploadSummary.skipped.length} existing artifact(s) (${formatBytes(skippedBytes)})`,
    );
    for (const artifact of uploadSummary.uploaded) {
      logJob(
        runningJob._id,
        `${config.artifactStorageLabel} uploaded ${artifact.key} (${formatBytes(artifact.bytes)}, ${artifact.contentType})`,
      );
    }
    for (const artifact of uploadSummary.skipped) {
      logJob(
        runningJob._id,
        `${config.artifactStorageLabel} skipped ${artifact.key} (${formatBytes(artifact.bytes)}, ${artifact.contentType})`,
      );
    }
    if (runningJob.pipelineRunId) {
      await convex.recordPipelineStage({
        runId: runningJob.pipelineRunId,
        appId,
        key: "upload",
        status: "completed",
      });
      await convex.recordPipelineStage({
        runId: runningJob.pipelineRunId,
        appId,
        key: "publish",
        status: "running",
      });
    }
    logJob(runningJob._id, "upload complete, recording ready version");
    await assertAppStillExists();
    activeStage = "publish";
    await convex.recordReadyVersion({
      backendDigest: buildResult.manifest.backend?.digest,
      appId,
      jobId: runningJob._id,
      manifestUrl: `${config.publicDevelopmentUrl}/${manifestKeyForVersion(appId, nextVersionNumber)}`,
      iconAssetPath: buildResult.manifest.iconUrl ?? iconAsset?.publicPath ?? null,
      buildLog: agentResult?.summary || buildResult.buildLog,
      stateJson: buildResult.stateJson,
      agentResult,
      files: nextFiles,
    });
    if (runningJob.pipelineRunId) {
      await convex.recordPipelineStage({
        runId: runningJob.pipelineRunId,
        appId,
        key: "publish",
        status: "completed",
      });
    }
    logJob(
      runningJob._id,
      `completed in ${Date.now() - startedAt}ms as v${nextVersionNumber}`,
    );
  } catch (error) {
    const message =
      error instanceof HarnessError
        ? error.message
        : error instanceof Error
          ? (error.stack ?? error.message)
          : String(error);
    await activityRecorder.flush().catch(error => logJob(runningJob._id, `Activity persistence failed: ${error instanceof Error ? error.message : error}`));
    await flushAgentStageUpdates().catch(() => undefined);
    logJob(runningJob._id, `failed after ${Date.now() - startedAt}ms`);
    console.error(message);
    const recoveryDecision = classifyFailure({
      stage: activeStage,
      message,
      recoveryAttempt: runningJob.recoveryAttempt ?? 0,
    });
    let autoRecoveryJobId: string | null = null;
    if (
      !process.env.SOFTBOX_RUNNER_CONFIG &&
      !runningJob.iconOnly &&
      recoveryDecision.shouldAutoRecover &&
      recoveryDecision.recoveryMode
    ) {
      const recoveryPrompt =
        recoveryDecision.recoveryMode === "repair_with_agent"
          ? buildRepairPrompt({
              originalPrompt: runningJob.prompt,
              stage: activeStage,
              message,
            })
          : runningJob.prompt;
      autoRecoveryJobId = await convex
        .enqueueFailureRecoveryJob({
          appId,
          failedJobId: runningJob._id,
          prompt: recoveryPrompt,
          recoveryMode: recoveryDecision.recoveryMode,
          sourceStage: activeStage,
          failureClassification: recoveryDecision.classification,
        })
        .catch(() => null);
      if (autoRecoveryJobId) {
        logJob(
          runningJob._id,
          `scheduled automatic ${recoveryDecision.recoveryMode} recovery as job ${autoRecoveryJobId} (${recoveryDecision.reason})`,
        );
      }
    }
    if (boxEngineContext) {
      await persistBoxRunUpdate(
        convex,
        boxEngineContext,
        buildFailedBoxRunUpdate(boxEngineContext, message),
      ).catch(() => undefined);
    }
    if (runningJob.pipelineRunId) {
      const failedAgentDetail = buildAgentTranscript(agentProgressMessages);
      for (const key of ["agent", "build", "upload", "publish"] as const) {
        await convex
          .recordPipelineStage({
            runId: runningJob.pipelineRunId,
            appId,
            key,
            status: "failed",
            detail:
              key === "agent" && failedAgentDetail
                ? `${failedAgentDetail}\n\n${message}${
                    autoRecoveryJobId
                      ? `\n\nAutomatic recovery queued: ${autoRecoveryJobId}`
                      : ""
                  }`
                : `${message}${autoRecoveryJobId ? `\n\nAutomatic recovery queued: ${autoRecoveryJobId}` : ""}`,
          })
          .catch(() => undefined);
      }
    }
    await convex.recordBuildFailure({
      appId,
      jobId: runningJob._id,
      buildLog: message,
      failureStage: activeStage,
      failureClassification: recoveryDecision.classification,
      agentResult,
    });
  } finally {
    if (nativeBuildRoot) await rm(dirname(nativeBuildRoot), { recursive: true, force: true });
  }

  return true;
}

export async function processNextJob(
  config: WorkerConfig,
  convex: ConvexRuntimeClient,
  bundler: LiveAppBundler,
  uploader: R2Uploader,
): Promise<boolean> {
  const pendingJobId = await pollPendingJob(convex);
  if (!pendingJobId) {
    return false;
  }

  return processJobById(config, convex, bundler, uploader, pendingJobId);
}
