import type { ExecutionChoice } from "./shared/machineProtocol";
import type { AgentObservation } from "./agent";
import { type BoxPolicy, type BoxStatus } from "./boxes";
import type { WorkerConfig } from "./config";
import type { AppConfigRecord, ConvexRuntimeClient } from "./convex";

export type BoxEngineContext = {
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
  policy: BoxPolicy;
};

export type BoxRunUpdate = {
  status: BoxStatus;
  agentId?: string | null;
  sessionId?: string | null;
  model?: string | null;
  provider?: string | null;
  lastRunAt?: number | null;
  lastError?: string | null;
};

export function resolveBoxEngineContext(args: {
  config: WorkerConfig;
  appId: string;
  liveAppRoot: string;
  appConfig: AppConfigRecord;
  execution?: ExecutionChoice;
}): BoxEngineContext | null {
  const { config, appId, liveAppRoot, appConfig } = args;

  const box = appConfig.box ?? null;
  if (!box) {
    return null;
  }
  const primaryBoxId = appConfig.primaryBox?.boxId ?? null;
  const isPrimaryBox = primaryBoxId ? box.boxId === primaryBoxId : true;

  const engine = args.execution?.harness ?? box.engine;
  if (!["codex", "claude-code", "opencode"].includes(engine)) {
    throw new Error(`Unsupported box engine: ${box.engine}`);
  }
  return {
    boxId: box.boxId,
    subjectId: box.subjectId ?? appId,
    subjectKind: box.subjectKind ?? "app",
    appId: box.appId ?? appId,
    engine,
    agentId: null,
    targetPath: box.targetPath ?? liveAppRoot,
    workspacePath: box.workspacePath ?? box.targetPath ?? liveAppRoot,
    sessionId: args.execution ? null : box.sessionId ?? (isPrimaryBox ? (appConfig.codexThreadId ?? null) : null),
    sessionKeyGeneration: 0,
    provider: engine === "claude-code" ? "anthropic" : engine === "opencode" ? (args.execution?.model.split("/")[0] ?? null) : "openai",
    model: config.agentModel ?? box.model ?? null,
    policy: box.policy ?? {},
  };
}

export function buildBoxUpsertArgs(
  context: BoxEngineContext,
  update: BoxRunUpdate,
): {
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
} {
  return {
    boxId: context.boxId,
    subjectId: context.subjectId,
    subjectKind: context.subjectKind,
    appId: context.appId,
    engine: context.engine,
    agentId: Object.prototype.hasOwnProperty.call(update, "agentId")
      ? (update.agentId ?? null)
      : context.agentId,
    targetPath: context.targetPath,
    workspacePath: context.workspacePath,
    sessionId: Object.prototype.hasOwnProperty.call(update, "sessionId")
      ? (update.sessionId ?? null)
      : context.sessionId,
    sessionKeyGeneration: context.sessionKeyGeneration,
    provider: Object.prototype.hasOwnProperty.call(update, "provider")
      ? (update.provider ?? null)
      : context.provider,
    model: Object.prototype.hasOwnProperty.call(update, "model")
      ? (update.model ?? null)
      : context.model,
    status: update.status,
    policy: context.policy,
    lastRunAt: update.lastRunAt,
    lastError: Object.prototype.hasOwnProperty.call(update, "lastError")
      ? (update.lastError ?? null)
      : undefined,
  };
}

export async function persistBoxRunUpdate(
  convex: ConvexRuntimeClient,
  context: BoxEngineContext | null,
  update: BoxRunUpdate,
): Promise<void> {
  if (!context) {
    return;
  }

  await convex.upsertBox(buildBoxUpsertArgs(context, update));
}

export function buildSuccessfulBoxRunUpdate(args: {
  context: BoxEngineContext;
  observation: Pick<AgentObservation, "agentId" | "model">;
  sessionId: string | null;
}): BoxRunUpdate {
  const normalizedModel = args.observation.model ?? args.context.model;
  return {
    status: "ready",
    agentId: args.observation.agentId ?? args.context.agentId,
    sessionId: args.sessionId ?? args.context.sessionId,
    provider: args.context.provider,
    model: normalizedModel,
    lastRunAt: Date.now(),
    lastError: null,
  };
}

export function buildFailedBoxRunUpdate(
  context: BoxEngineContext,
  message: string,
): BoxRunUpdate {
  return {
    status: "error",
    agentId: context.agentId,
    sessionId: context.sessionId,
    provider: context.provider,
    model: context.model,
    lastRunAt: Date.now(),
    lastError: message,
  };
}
