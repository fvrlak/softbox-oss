import { jobExecution } from "./convex";
import type { AgentActivity } from "./shared/agentActivity";
import { sourceChangeDetail } from "./sourceChangeDetail";
import { consumeCodexStream, type AgentProgressHandler } from "./codexStream";
export type { AgentProgressHandler } from "./codexStream";
import { harnessAdapter } from "./harnesses/registry";
import { executionForWorkspace } from "./runner/build";
import { HarnessError } from "./harnesses/types";
import { cleanAgentEnvironment } from "./harnesses/environment";
import { performance } from "node:perf_hooks";
import { relative } from "node:path";
import type { Codex, ThreadOptions } from "@openai/codex-sdk";
import type { LiveAppState } from "./shared/liveApp";
import {
  normalizeSourcePath,
  readLiveAppFiles,
  type SourceFile,
} from "./filesystem";

const codexThreads = new Map<string, ReturnType<Codex["startThread"]>>();

export type ClaudeStructuredOutput = {
  summary: string;
  changed_files: string[];
  notes?: string;
};

export type SourceFileDiff = {
  writtenFiles: SourceFile[];
  deletedPaths: string[];
};

export type RewriteRequest = {
  prompt: string;
  files: SourceFile[];
  liveAppLabel: string;
  liveAppInstructionsPath?: string;
  latestBuildError: string | null;
  latestRuntimeError: string | null;
  currentState: LiveAppState | null;
  codexThreadId?: string | null;
  boxContext?: {
    boxId: string;
    engine: string;
    role?: string | null;
    instructions?: string | null;
    readOnly?: boolean;
    proposalOnly?: boolean;
    canPromote?: boolean;
  } | null;
  primaryTargetFiles?: string[];
};

export type AgentCliConfig = {
  harness?: "codex" | "claude-code" | "opencode";
  connectionRevision?: number;
  appId: string;
  boxId?: string | null;
  command: string;
  model?: string;
  projectRoot: string;
  liveAppRoot: string;
  liveAppLabel: string;
};

export type CodexThreadState = {
  threadId: string | null;
};

export type AgentRunMode = "codex_sdk" | "harness";

export type AgentRunMetrics = {
  mode: AgentRunMode;
  reusedThread: boolean | null;
  argsCount: number | null;
  stdoutChars: number;
  stderrChars: number;
  runMs: number;
};

export type AgentObservation = {
  mode: AgentRunMode;
  model: string | null;
  command: string;
  agentId: string | null;
  thread: "reused" | "new" | "n/a";
  sessionKey: string | null;
  sessionId: string | null;
  requestChars: number;
  promptChars: number;
  editableFiles: number;
  sourceBytes: number;
  likelyTargetFiles: string[];
  timings: {
    buildPromptMs: number;
    agentRunMs: number;
    rereadFilesMs: number;
    diffMs: number;
    summarizeMs: number;
    totalRewriteMs: number;
  };
  output: {
    stdoutChars: number;
    stderrChars: number;
    changedPaths: number;
    writtenFiles: number;
    deletedPaths: number;
    changedPreview: string[];
  };
};

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, "");
}

function normalizeAgentProgressLine(line: string): string | null {
  let cleaned = stripAnsi(line).replace(/\r/g, "").trim();
  if (!cleaned) {
    return null;
  }

  cleaned = cleaned
    .replace(/^\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:\d{2})?\s+/u, "")
    .trim();
  cleaned = cleaned.replace(/^[-*]\s+/u, "").trim();

  if (!cleaned) {
    return null;
  }

  if (/^\S+\s+durationMs=\d+\s+active=\d+\s+queued=\d+$/u.test(cleaned)) {
    return null;
  }

  if (
    /^(agent observation|stdout:|stderr:|commit:|warning:|error:)/iu.test(
      cleaned,
    ) ||
    /^(mode|command|model|agent_id|thread|session_key|session_id|timeout_ms|request_chars|prompt_chars|editable_files|source_bytes|likely_targets):/iu.test(
      cleaned,
    ) ||
    /^(build_prompt|agent_turn|reread_files|diff|summarize|total_rewrite|stdout_chars|stderr_chars|changed_paths|written_files|deleted_paths|changed_preview):/iu.test(
      cleaned,
    )
  ) {
    return null;
  }

  if (/^\[[^\]]+\]/u.test(cleaned)) {
    return null;
  }

  return cleaned;
}

export function extractAgentProgressMessages(text: string): string[] {
  const messages: string[] = [];
  const seen = new Set<string>();

  for (const segment of stripAnsi(text).replace(/\r/g, "\n").split(/\n+/u)) {
    const normalized = normalizeAgentProgressLine(segment);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    messages.push(normalized);
  }

  return messages;
}

function emitAgentProgressMessages(
  text: string,
  onProgress?: AgentProgressHandler,
) {
  if (!onProgress) {
    return;
  }
  for (const message of extractAgentProgressMessages(text)) {
    onProgress(message);
  }
}

export function getCodexThreadKey(
  config: Pick<
    AgentCliConfig,
    | "appId"
    | "boxId"
    | "projectRoot"
    | "liveAppRoot"
    | "harness"
    | "connectionRevision"
    | "model"
  >,
): string {
  return [
    config.boxId ?? config.appId,
    config.appId,
    config.projectRoot,
    config.liveAppRoot,
    config.harness ?? "codex",
    String(config.connectionRevision ?? 0),
    config.model ?? "",
  ].join("\u0000");
}

export function buildCodexThreadOptions(config: AgentCliConfig): ThreadOptions {
  return {
    model: config.model,
    sandboxMode: "workspace-write",
    workingDirectory: config.projectRoot,
    skipGitRepoCheck: true,
    approvalPolicy: "never",
    networkAccessEnabled: true,
    additionalDirectories: [config.liveAppRoot],
  };
}

export function buildAgentArgs(
  config: AgentCliConfig,
  prompt: string,
  outputFile?: string,
): string[] {
  if ((config.harness ?? "codex") === "codex") {
    const args = [
      "exec",
      "--sandbox",
      "workspace-write",
      "--skip-git-repo-check",
      "--color",
      "never",
      "--cd",
      config.projectRoot,
    ];

    if (outputFile) {
      args.push("--output-last-message", outputFile);
    }

    if (config.model) {
      args.push("--model", config.model);
    }

    args.push(prompt);
    return args;
  }

  throw new HarnessError("unavailable");
}

export function selectLikelyTargetFiles(
  prompt: string,
  files: SourceFile[],
  liveAppLabel: string,
): string[] {
  const normalizedPrompt = prompt.toLowerCase();
  const available = new Set(files.map((file) => file.path));
  const availableByLowercasePath = new Map(
    files.map((file) => [file.path.toLowerCase(), file.path]),
  );
  const targets = new Set<string>();

  const add = (...paths: string[]) => {
    for (const path of paths) {
      const resolved = available.has(path)
        ? path
        : availableByLowercasePath.get(path.toLowerCase());
      if (resolved) {
        targets.add(resolved);
      }
    }
  };

  const looksLikeCrm = liveAppLabel.includes("crm");
  const looksLikeStandaloneVite =
    available.has("src/App.tsx") ||
    available.has("src/main.tsx") ||
    available.has("src/App.jsx") ||
    available.has("src/main.jsx");

  if (looksLikeCrm) {
    add("src/app.tsx", "src/styles.css", "src/defaultState.ts", "src/types.ts");
    if (
      /\b(css|style|layout|card|table|button|panel|modal|drawer|spacing|color|font)\b/.test(
        normalizedPrompt,
      )
    ) {
      add("src/app.tsx", "src/styles.css");
    }
    if (
      /\b(data|deal|contact|customer|lead|pipeline|record|csv)\b/.test(
        normalizedPrompt,
      )
    ) {
      add("src/defaultState.ts", "src/types.ts", "src/app.tsx");
    }
  } else if (looksLikeStandaloneVite) {
    add(
      "src/App.tsx",
      "src/App.css",
      "src/index.css",
      "src/defaultState.ts",
      "src/sqlite.ts",
      "src/types.ts",
    );
    if (
      /\b(button|click|show|list|render|display|table|card|panel|modal|input|form|counter)\b/.test(
        normalizedPrompt,
      )
    ) {
      add("src/App.tsx", "src/App.css", "src/index.css");
    }
    if (
      /\b(sqlite|db|database|customer|customers|lead|leads|prospect|prospects|record|records|seed|query)\b/.test(
        normalizedPrompt,
      )
    ) {
      add("src/sqlite.ts", "src/App.tsx");
    }
    if (/\b(state|default|initial|shell|adapter)\b/.test(normalizedPrompt)) {
      add("src/defaultState.ts", "src/types.ts", "src/adapter/AppShell.tsx");
    }
  } else {
    add(
      "src/app.tsx",
      "src/scene.tsx",
      "src/defaultState.ts",
      "src/objects.ts",
      "src/styles.css",
    );
    if (
      /\b(camera|grid|plane|scene|canvas|orbit|pan|zoom|rotate|three|object|cube|sphere|torus|mesh|position|rotation|scale|color)\b/.test(
        normalizedPrompt,
      )
    ) {
      add(
        "src/scene.tsx",
        "src/defaultState.ts",
        "src/objects.ts",
        "src/app.tsx",
      );
    }
    if (/\b(style|label|css|font|ui)\b/.test(normalizedPrompt)) {
      add("src/styles.css", "src/scene.tsx", "src/app.tsx");
    }
    if (/\b(state|default|initial|seed|reset)\b/.test(normalizedPrompt)) {
      add("src/defaultState.ts", "src/app.tsx", "src/objects.ts");
    }
  }

  if (targets.size === 0) {
    return files.slice(0, Math.min(4, files.length)).map((file) => file.path);
  }

  return [...targets].sort((left, right) => left.localeCompare(right));
}

export function countSourceBytes(files: SourceFile[]): number {
  return files.reduce(
    (sum, file) => sum + Buffer.byteLength(file.content, "utf8"),
    0,
  );
}

export function buildClaudePrompt(request: RewriteRequest): string {
  const instructionsPath =
    request.liveAppInstructionsPath ?? `${request.liveAppLabel}/AGENTS.md`;
  const sections = [`Read ${instructionsPath} before making changes.`];

  if (request.boxContext) {
    const behaviorLines = [
      `- box_id: ${request.boxContext.boxId}`,
      `- engine: ${request.boxContext.engine}`,
      request.boxContext.role ? `- role: ${request.boxContext.role}` : null,
      request.boxContext.readOnly ? "- read_only: true" : null,
      request.boxContext.proposalOnly ? "- proposal_only: true" : null,
      request.boxContext.canPromote ? "- can_promote: true" : null,
      request.boxContext.instructions
        ? `- instructions:\n${request.boxContext.instructions}`
        : null,
    ].filter((line): line is string => Boolean(line));

    if (behaviorLines.length) {
      sections.push(`Box context:\n${behaviorLines.join("\n")}`);
    }
  }

  sections.push(`User request:\n${request.prompt}`);

  if (request.primaryTargetFiles?.length) {
    sections.push(
      `Likely files to inspect first:\n${request.primaryTargetFiles.join("\n")}`,
    );
  }

  return sections.join("\n\n");
}

function buildLiveAppInstructionsPath(
  projectRoot: string,
  liveAppRoot: string,
): string {
  return `${relative(projectRoot, liveAppRoot).replaceAll("\\", "/") || "."}/AGENTS.md`;
}

function formatMs(value: number): string {
  return `${value.toFixed(1)}ms`;
}

export function buildAgentStageStartDetail(args: {
  command: string;
  model?: string;
  agentId?: string | null;
  requestChars: number;
  editableFiles: number;
  sourceBytes: number;
  likelyTargetFiles: string[];
}): string {
  return [
    "starting agent rewrite",
    `- command: ${args.command}`,
    `- model: ${args.model ?? "default"}`,
    `- agent_id: ${args.agentId ?? "n/a"}`,
    `- request_chars: ${args.requestChars}`,
    `- editable_files: ${args.editableFiles}`,
    `- source_bytes: ${args.sourceBytes}`,
    `- likely_targets: ${args.likelyTargetFiles.join(", ") || "none inferred"}`,
  ].join("\n");
}

export function formatAgentObservation(observation: AgentObservation): string {
  return [
    "agent observation",
    `- mode: ${observation.mode}`,
    `- command: ${observation.command}`,
    `- model: ${observation.model ?? "default"}`,
    `- agent_id: ${observation.agentId ?? "n/a"}`,
    `- thread: ${observation.thread}`,
    `- session_key: ${observation.sessionKey ?? "n/a"}`,
    `- session_id: ${observation.sessionId ?? "n/a"}`,
    `- request_chars: ${observation.requestChars}`,
    `- prompt_chars: ${observation.promptChars}`,
    `- editable_files: ${observation.editableFiles}`,
    `- source_bytes: ${observation.sourceBytes}`,
    `- likely_targets: ${observation.likelyTargetFiles.join(", ") || "none inferred"}`,
    "- timing:",
    `  build_prompt: ${formatMs(observation.timings.buildPromptMs)}`,
    `  agent_turn: ${formatMs(observation.timings.agentRunMs)}`,
    `  reread_files: ${formatMs(observation.timings.rereadFilesMs)}`,
    `  diff: ${formatMs(observation.timings.diffMs)}`,
    `  summarize: ${formatMs(observation.timings.summarizeMs)}`,
    `  total_rewrite: ${formatMs(observation.timings.totalRewriteMs)}`,
    "- output:",
    `  stdout_chars: ${observation.output.stdoutChars}`,
    `  stderr_chars: ${observation.output.stderrChars}`,
    `  changed_paths: ${observation.output.changedPaths}`,
    `  written_files: ${observation.output.writtenFiles}`,
    `  deleted_paths: ${observation.output.deletedPaths}`,
    `  changed_preview: ${observation.output.changedPreview.join(", ") || "none"}`,
  ].join("\n");
}

export function diffEditedSourceFiles(
  beforeFiles: SourceFile[],
  afterFiles: SourceFile[],
): SourceFileDiff {
  const beforeByPath = new Map(
    beforeFiles.map((file) => [file.path, file.content]),
  );
  const afterByPath = new Map(
    afterFiles.map((file) => [file.path, file.content]),
  );

  const deletedPaths = beforeFiles
    .filter((file) => !afterByPath.has(file.path))
    .map((file) => file.path)
    .sort((left, right) => left.localeCompare(right));

  const writtenFiles = afterFiles
    .filter((file) => beforeByPath.get(file.path) !== file.content)
    .map((file) => ({
      path: normalizeSourcePath(file.path),
      content: file.content,
    }));

  return {
    writtenFiles,
    deletedPaths,
  };
}

export function summarizeClaudeOutput(
  stdout: string,
  changedPaths: string[],
  liveAppLabel = "live-app-template",
): ClaudeStructuredOutput {
  const cleaned = stdout.trim();
  const scopedChangedPaths = changedPaths.map(
    (path) => `${liveAppLabel}/${path}`,
  );

  if (!cleaned) {
    return {
      summary: `Agent updated ${scopedChangedPaths.length} file(s) in ${liveAppLabel}/src.`,
      changed_files: scopedChangedPaths,
    };
  }

  const firstParagraph = cleaned.split(/\n\s*\n/u)[0] ?? cleaned;
  const firstUsefulLine =
    firstParagraph
      .split("\n")
      .map((line) => line.replace(/^[-*]\s+/, "").trim())
      .find(Boolean) ?? cleaned;
  const summary =
    firstUsefulLine.length > 240
      ? `${firstUsefulLine.slice(0, 237)}...`
      : firstUsefulLine;

  return {
    summary,
    changed_files: scopedChangedPaths,
    notes: cleaned === summary ? undefined : cleaned,
  };
}

type AgentExecutionResult = {
  stdout: string;
  stderr: string;
  metrics: AgentRunMetrics;
  codexThreadId: string | null;
  sessionKey: string | null;
  model: string | null;
};

export async function runCodexSdk(
  config: AgentCliConfig,
  prompt: string,
  threadState?: CodexThreadState | null,
  onProgress?: AgentProgressHandler,
  onActivity?: (item: AgentActivity) => void,
): Promise<AgentExecutionResult> {
  if (process.env.SOFTBOX_ENVIRONMENT)
    throw new Error(
      "Hosted execution requires the portable machine-local harness.",
    );
  const threadKey = getCodexThreadKey(config);
  let thread = codexThreads.get(threadKey);
  let reusedThread = true;

  const codex = new (await import("@openai/codex-sdk")).Codex({
    codexPathOverride: config.command,
    env: {
      ...cleanAgentEnvironment(process.env),
      ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
    },
  });
  if (!thread) {
    if (threadState?.threadId) {
      thread = codex.resumeThread(
        threadState.threadId,
        buildCodexThreadOptions(config),
      );
    } else {
      reusedThread = false;
      thread = codex.startThread(buildCodexThreadOptions(config));
    }
    codexThreads.set(threadKey, thread);
  }

  console.log(
    `[worker] invoking Codex SDK thread (${reusedThread ? "reused" : "new"})`,
  );

  const startedAt = performance.now();

  try {
    let turn;
    try {
      turn = await consumeCodexStream(
        (await thread.runStreamed(prompt)).events,
        onProgress,
        onActivity,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      // Convex can retain a thread ID after its local rollout files have moved or
      // disappeared. Resume failed before execution, so one fresh turn is safe.
      if (
        !reusedThread ||
        !thread.id ||
        !message.includes("thread/resume") ||
        !message.includes(`no rollout found for thread id ${thread.id}`)
      )
        throw error;
      console.log(
        "[worker] Codex conversation files are missing; starting a new thread with the current workspace and request.",
      );
      thread = codex.startThread(buildCodexThreadOptions(config));
      reusedThread = false;
      codexThreads.set(threadKey, thread);
      turn = await consumeCodexStream(
        (await thread.runStreamed(prompt)).events,
        onProgress,
        onActivity,
      );
    }
    return {
      stdout: turn.finalResponse,
      stderr: "",
      codexThreadId: thread.id,
      sessionKey: null,
      model: config.model ?? null,
      metrics: {
        mode: "codex_sdk",
        reusedThread,
        argsCount: null,
        stdoutChars: turn.finalResponse.length,
        stderrChars: 0,
        runMs: performance.now() - startedAt,
      },
    };
  } catch (error) {
    codexThreads.delete(threadKey);
    const message =
      "Check local Codex authentication, permissions and usage limits.";
    throw new Error(
      reusedThread && thread.id
        ? `Codex SDK failed while resuming thread ${thread.id}: ${message}`
        : `Codex SDK run failed: ${message}`,
    );
  }
}

async function runAgent(
  config: AgentCliConfig,
  prompt: string,
  threadState?: CodexThreadState | null,
  onProgress?: AgentProgressHandler,
  onActivity?: (item: AgentActivity) => void,
): Promise<AgentExecutionResult> {
  if (process.env.SOFTBOX_RUNNER_CONFIG) {
    const boundary = await executionForWorkspace(config.liveAppRoot);
    if (
      boundary.appId !== config.appId ||
      !config.model ||
      config.connectionRevision === undefined
    )
      throw new HarnessError("unavailable");
    const started = performance.now();
    const result = await harnessAdapter(boundary.config, config.harness ?? "codex").run({
      appId: config.appId,
      model: config.model,
      connectionRevision: config.connectionRevision,
      signal: jobExecution.getStore()?.signal,
      prompt,
      onProgress,
    });
    return {
      stdout: result.text,
      stderr: "",
      codexThreadId: result.session.id,
      sessionKey: null,
      model: config.model,
      metrics: {
        mode: "harness",
        reusedThread: result.resumed,
        argsCount: null,
        stdoutChars: result.text.length,
        stderrChars: 0,
        runMs: performance.now() - started,
      },
    };
  }
  if ((config.harness ?? "codex") !== "codex") throw new HarnessError("unavailable");
  return runCodexSdk(config, prompt, threadState, onProgress, onActivity);
}

export async function rewriteLiveAppFiles(
  config: AgentCliConfig,
  request: RewriteRequest,
  options?: {
    onProgress?: AgentProgressHandler;
    onActivity?: (item: AgentActivity) => void;
  },
): Promise<{
  summary: string;
  details: ClaudeStructuredOutput;
  observation: AgentObservation;
  codexThreadId: string | null;
  files: SourceFile[];
  deletedPaths: string[];
  allFiles: SourceFile[];
}> {
  const totalStartedAt = performance.now();
  const buildPromptStartedAt = performance.now();
  const prompt = buildClaudePrompt({
    ...request,
    liveAppInstructionsPath: process.env.SOFTBOX_RUNNER_CONFIG
      ? "/workspace/AGENTS.md"
      : buildLiveAppInstructionsPath(config.projectRoot, config.liveAppRoot),
  });
  const buildPromptMs = performance.now() - buildPromptStartedAt;
  const result = await runAgent(
    config,
    prompt,
    {
      threadId: request.codexThreadId ?? null,
    },
    options?.onProgress,
    options?.onActivity,
  );
  const rereadStartedAt = performance.now();
  const nextFiles = await readLiveAppFiles(config.liveAppRoot);
  const rereadFilesMs = performance.now() - rereadStartedAt;
  const diffStartedAt = performance.now();
  const diff = diffEditedSourceFiles(request.files, nextFiles);
  const diffMs = performance.now() - diffStartedAt;
  const changedPaths = [
    ...diff.writtenFiles.map((file) => file.path),
    ...diff.deletedPaths,
  ].sort((left, right) => left.localeCompare(right));
  for (const path of changedPaths) {
    const before = request.files.find((file) => file.path === path)?.content;
    const after = nextFiles.find((file) => file.path === path)?.content;
    options?.onActivity?.({
      itemId: `source-diff:${path}`,
      kind: "files",
      status: "completed",
      label:
        `${after === undefined ? "Deleted" : before === undefined ? "Added" : "Updated"} ${path}`.slice(
          0,
          500,
        ),
      detail: sourceChangeDetail(path, before, after),
    });
  }
  const summarizeStartedAt = performance.now();
  const details = summarizeClaudeOutput(
    result.stdout,
    changedPaths,
    config.liveAppLabel,
  );
  const summarizeMs = performance.now() - summarizeStartedAt;
  const observation: AgentObservation = {
    mode: result.metrics.mode,
    model: result.model ?? config.model ?? null,
    command: config.command,
    agentId: null,
    thread:
      result.metrics.reusedThread === null
        ? "n/a"
        : result.metrics.reusedThread
          ? "reused"
          : "new",
    sessionKey: result.sessionKey,
    sessionId: result.codexThreadId,
    requestChars: request.prompt.trim().length,
    promptChars: prompt.length,
    editableFiles: request.files.length,
    sourceBytes: countSourceBytes(request.files),
    likelyTargetFiles: request.primaryTargetFiles ?? [],
    timings: {
      buildPromptMs,
      agentRunMs: result.metrics.runMs,
      rereadFilesMs,
      diffMs,
      summarizeMs,
      totalRewriteMs: performance.now() - totalStartedAt,
    },
    output: {
      stdoutChars: result.metrics.stdoutChars,
      stderrChars: result.metrics.stderrChars,
      changedPaths: changedPaths.length,
      writtenFiles: diff.writtenFiles.length,
      deletedPaths: diff.deletedPaths.length,
      changedPreview: changedPaths.slice(0, 8),
    },
  };

  if (changedPaths.length === 0) {
    return {
      summary:
        details.summary.trim() ||
        "Agent made no source-file changes for this request.",
      details: {
        ...details,
        changed_files: [],
      },
      observation,
      codexThreadId: result.codexThreadId,
      files: [],
      deletedPaths: [],
      allFiles: nextFiles,
    };
  }

  return {
    summary:
      details.summary.trim() || `Agent changed ${changedPaths.length} file(s)`,
    details,
    observation,
    codexThreadId: result.codexThreadId,
    files: diff.writtenFiles,
    deletedPaths: diff.deletedPaths,
    allFiles: nextFiles,
  };
}
