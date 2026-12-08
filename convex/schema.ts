import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { nativeSourceValidator } from "./nativePreview";
import {
  capabilities,
  connections,
  execution,
  updateStatus,
  features,
  resources,
} from "./machineValidators";

const agentResult = v.object({
  summary: v.string(),
  changed_files: v.array(v.string()),
  notes: v.optional(v.string()),
});

const pipelineStageStatus = v.union(
  v.literal("running"),
  v.literal("completed"),
  v.literal("failed"),
);

const failureClassification = v.union(
  v.literal("infra_transient"),
  v.literal("code_app"),
  v.literal("unknown"),
);

const recoveryMode = v.union(
  v.literal("stage_retry"),
  v.literal("repair_with_agent"),
);

const boxStatus = v.union(
  v.literal("unknown"),
  v.literal("ready"),
  v.literal("running"),
  v.literal("error"),
);

const boxPolicy = v.object({
  transport: v.optional(v.string()),
  routingMode: v.optional(v.string()),
  workspaceIsolation: v.optional(v.string()),
  sessionKeyPrefix: v.optional(v.string()),
  role: v.optional(v.union(v.string(), v.null())),
  instructions: v.optional(v.union(v.string(), v.null())),
  readOnly: v.optional(v.boolean()),
  proposalOnly: v.optional(v.boolean()),
  canPromote: v.optional(v.boolean()),
});

const templateSourceStatus = v.union(
  v.literal("unknown"),
  v.literal("available"),
  v.literal("missing"),
);

export const workspaceMachineSpecs = v.object({
  cpu: v.number(),
  memoryGiB: v.number(),
  diskGiB: v.number(),
});

export default defineSchema({
  accountResets: defineTable({
    ownerId: v.string(),
    email: v.string(),
    environment: v.union(v.literal("staging"), v.literal("production")),
    deleteLogin: v.boolean(),
    phase: v.union(
      v.literal("external"),
      v.literal("records"),
      v.literal("login"),
      v.literal("done"),
    ),
    sandboxes: v.array(
      v.object({ reference: v.string(), setupName: v.optional(v.string()) }),
    ),
    snapshots: v.array(v.string()),
    workspaceIds: v.array(v.string()),
    machineIds: v.array(v.id("machines")),
    tableIndex: v.number(),
    startedAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_email", ["email"]),
  operationalUsage: defineTable({
    workspaceId: v.string(),
    key: v.string(),
    bucket: v.number(),
    value: v.number(),
    expiresAt: v.number(),
  }).index("by_workspace_key_bucket", ["workspaceId", "key", "bucket"])
    .index("by_workspace_bucket", ["workspaceId", "bucket"])
    .index("by_expiry", ["expiresAt"]),
  starterInstalls: defineTable({
    workspaceId: v.string(),
    machineId: v.id("machines"),
    appId: v.string(),
    key: v.union(v.literal("tasks"), v.literal("mini-crm")),
    revision: v.number(),
    state: v.union(
      v.literal("installing"),
      v.literal("installed"),
      v.literal("deleted"),
    ),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_appId", ["appId"]),
  machineRequests: defineTable({
    machineId: v.id("machines"),
    workspaceId: v.string(),
    nonceHash: v.string(),
    bodyHash: v.string(),
    path: v.string(),
    method: v.string(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
    trafficBucket: v.optional(v.number()),
    settledAt: v.optional(v.number()),
  }),
  runnerReleases: defineTable({
    version: v.string(),
    payload: v.string(),
    signature: v.string(),
    publishedAt: v.number(),
  }).index("by_version", ["version"]),
  machines: defineTable({
    workspaceId: v.string(),
    ownerId: v.string(),
    provider: v.union(v.literal("daytona"), v.literal("vps")),
    providerRef: v.optional(v.string()),
    endpoint: v.optional(v.string()),
    credentialPublicKey: v.optional(v.string()),
    publicKeyFingerprint: v.string(),
    runnerVersion: v.string(),
    protocolVersion: v.number(),
    capabilities,
    connections,
    features: v.optional(features),
    resources: v.optional(resources),
    credentialHash: v.string(),
    credentialRevision: v.number(),
    connectionStatus: v.union(
      v.literal("paired"),
      v.literal("ready"),
      v.literal("busy"),
      v.literal("error"),
      v.literal("revoked"),
    ),
    heartbeatAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    update: updateStatus,
    activationRevision: v.optional(v.number()),
    updateRequest: v.optional(
      v.object({
        releaseId: v.id("runnerReleases"),
        revision: v.number(),
        choice: v.union(
          v.literal("now"),
          v.literal("next-restart"),
          v.literal("later"),
        ),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_credential", ["credentialHash"]),
  machineCredentialHistory: defineTable({
    machineId: v.id("machines"),
    credentialHash: v.string(),
    createdAt: v.number(),
  }).index("by_credential", ["credentialHash"]),
  machinePairings: defineTable({
    workspaceId: v.string(),
    ownerId: v.string(),
    codeHash: v.string(),
    provider: v.union(v.literal("daytona"), v.literal("vps")),
    providerRef: v.optional(v.string()),
    endpoint: v.optional(v.string()),
    publicKeyFingerprint: v.string(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
    trafficBucket: v.optional(v.number()),
    settledAt: v.optional(v.number()),
    machineId: v.optional(v.id("machines")),
    createdAt: v.number(),
  })
    .index("by_code", ["codeHash"])
    .index("by_workspace", ["workspaceId"]),
  credentialSetups: defineTable({
    action: v.optional(
      v.union(
        v.literal("api-key"),
        v.literal("device-login"),
        v.literal("disconnect"),
        v.literal("status"),
      ),
    ),
    machineId: v.id("machines"),
    workspaceId: v.string(),
    ownerId: v.string(),
    nonce: v.string(),
    expiresAt: v.number(),
    state: v.union(
      v.literal("issued"),
      v.literal("queued"),
      v.literal("taken"),
      v.literal("finished"),
    ),
    envelope: v.optional(v.string()),
    response: v.optional(v.string()),
    failed: v.optional(v.boolean()),
  })
    .index("by_machine_state", ["machineId", "state"])
    .index("by_machine_nonce", ["machineId", "nonce"]),
  vpsSetups: defineTable({
    workspaceId: v.string(),
    ownerId: v.string(),
    host: v.string(),
    port: v.number(),
    username: v.string(),
    endpoint: v.string(),
    installation: v.string(),
    encryptedSecret: v.optional(v.string()),
    hostKey: v.optional(v.string()),
    state: v.union(
      v.literal("running"),
      v.literal("error"),
      v.literal("ready"),
    ),
    phase: v.string(),
    message: v.string(),
    generation: v.number(),
    lease: v.number(),
    leaseUntil: v.number(),
    startedAt: v.number(),
    checkingAt: v.optional(v.number()),
    packageId: v.optional(v.id("_storage")),
    packageHash: v.optional(v.string()),
    fingerprint: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
  }).index("by_workspace", ["workspaceId"]),
  daytonaSetups: defineTable({
    workspaceId: v.string(),
    ownerId: v.string(),
    phase: v.string(),
    state: v.union(
      v.literal("running"),
      v.literal("error"),
      v.literal("ready"),
    ),
    generation: v.number(),
    lease: v.number(),
    leaseUntil: v.number(),
    startedAt: v.number(),
    message: v.string(),
    sandboxId: v.optional(v.string()),
    packageId: v.optional(v.id("_storage")),
    packageHash: v.optional(v.string()),
    fingerprint: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
  }).index("by_workspace", ["workspaceId"]),
  workspaces: defineTable({
    onboardingCompleted: v.optional(v.boolean()),
    activeMachineId: v.optional(v.id("machines")),
    execution: v.optional(execution),
    workspaceId: v.string(),
    ownerId: v.string(),
    sandboxId: v.string(),
    connectionRevision: v.number(),
    operation: v.optional(v.string()),
    operationAt: v.optional(v.number()),
    runtimeStatus: v.optional(v.string()),
    machineSpecs: v.optional(workspaceMachineSpecs),
    powerLog: v.optional(
      v.array(
        v.object({
          label: v.string(),
          state: v.union(
            v.literal("running"),
            v.literal("ok"),
            v.literal("error"),
          ),
          at: v.number(),
          detail: v.optional(v.string()),
        }),
      ),
    ),
  })
    .index("by_owner", ["ownerId"])
    .index("by_workspace", ["workspaceId"])
    .index("by_sandbox", ["sandboxId"]),
  connections: defineTable({
    ownerId: v.string(),
    provider: v.literal("daytona"),
    encryptedSecret: v.string(),
    revision: v.number(),
    updatedAt: v.number(),
  }).index("by_owner_provider", ["ownerId", "provider"]),
  securityEvents: defineTable({
    ownerId: v.string(),
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    action: v.string(),
    createdAt: v.number(),
  }).index("by_owner", ["ownerId"]),
  apps: defineTable({
    interruptedJobId: v.optional(v.id("jobs")),
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    appId: v.string(),
    slug: v.optional(v.string()),
    name: v.string(),
    description: v.optional(v.union(v.string(), v.null())),
    iconAssetPath: v.optional(v.union(v.string(), v.null())),
    codexThreadId: v.optional(v.union(v.string(), v.null())),
    templateSourceStatus: v.optional(templateSourceStatus),
    templateSourcePath: v.optional(v.union(v.string(), v.null())),
    templateSourceMessage: v.optional(v.union(v.string(), v.null())),
    templateSourceCheckedAt: v.optional(v.union(v.number(), v.null())),
    lastCandidateVersionNumber: v.optional(v.number()),
    activeVersionId: v.optional(v.id("versions")),
    previewCursorVersionNumber: v.optional(v.number()),
    currentStateJson: v.union(v.string(), v.null()),
    lastBuildError: v.union(v.string(), v.null()),
    lastRuntimeError: v.union(v.string(), v.null()),
    updatedAt: v.number(),
  }).index("by_appId", ["appId"]),
  boxes: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    boxId: v.string(),
    subjectId: v.optional(v.string()),
    subjectKind: v.optional(v.string()),
    appId: v.union(v.string(), v.null()),
    engine: v.optional(v.string()),
    agentId: v.union(v.string(), v.null()),
    targetPath: v.optional(v.union(v.string(), v.null())),
    workspacePath: v.union(v.string(), v.null()),
    sessionId: v.union(v.string(), v.null()),
    sessionKeyGeneration: v.optional(v.number()),
    provider: v.union(v.string(), v.null()),
    model: v.union(v.string(), v.null()),
    status: boxStatus,
    policy: boxPolicy,
    lastRunAt: v.union(v.number(), v.null()),
    lastError: v.union(v.string(), v.null()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_boxId", ["boxId"])
    .index("by_appId", ["appId"])
    .index("by_subjectId", ["subjectId"]),
  shellSelections: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    shellId: v.string(),
    selectedAppId: v.union(v.string(), v.null()),
    updatedAt: v.number(),
  })
    .index("by_shellId", ["shellId"])
    .index("by_selectedAppId", ["selectedAppId"]),
  appFiles: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    appId: v.string(),
    path: v.string(),
    content: v.string(),
    updatedAt: v.number(),
  })
    .index("by_appId", ["appId"])
    .index("by_appId_and_path", ["appId", "path"]),
  jobs: defineTable({
    nativeSource: v.optional(nativeSourceValidator),
    execution: v.optional(execution),
    iconOnly: v.optional(v.boolean()),
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    appId: v.string(),
    boxId: v.optional(v.union(v.string(), v.null())),
    prompt: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("running"),
      v.literal("failed"),
      v.literal("completed"),
    ),
    submittedAt: v.number(),
    candidateVersionNumber: v.optional(v.number()),
    claimId: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    interruptedAt: v.optional(v.number()),
    claimedAt: v.optional(v.number()),
    baseVersionId: v.optional(v.id("versions")),
    buildError: v.optional(v.string()),
    failureStage: v.optional(v.string()),
    failureClassification: v.optional(failureClassification),
    agentResult: v.optional(agentResult),
    resultVersionId: v.optional(v.id("versions")),
    pipelineRunId: v.optional(v.id("pipelineRuns")),
    recoveryMode: v.optional(recoveryMode),
    recoveryParentJobId: v.optional(v.id("jobs")),
    recoveryAttempt: v.optional(v.number()),
    autoRecoveryTriggered: v.optional(v.boolean()),
    autoRecoveryJobId: v.optional(v.id("jobs")),
  })
    .index("by_status", ["status"])
    .index("by_status_and_submittedAt", ["status", "submittedAt"])
    .index("by_workspace_status", ["workspaceId", "status", "submittedAt"])
    .index("by_app_status", ["appId", "status", "submittedAt"])
    .index("by_app_candidate", ["appId", "candidateVersionNumber"])
    .index("by_submittedAt", ["submittedAt"])
    .index("by_appId_and_submittedAt", ["appId", "submittedAt"])
    .index("by_nativeCapture", ["appId", "nativeSource.captureId"]),
  versions: defineTable({
    backendDigest: v.optional(v.string()),
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    appId: v.string(),
    versionNumber: v.number(),
    status: v.union(
      v.literal("ready"),
      v.literal("active"),
      v.literal("failed"),
    ),
    manifestUrl: v.string(),
    iconAssetPath: v.optional(v.union(v.string(), v.null())),
    buildLog: v.string(),
    runtimeHealth: v.union(
      v.literal("pending"),
      v.literal("healthy"),
      v.literal("failed"),
    ),
    agentResult: v.optional(agentResult),
    stateJson: v.string(),
    createdAt: v.number(),
  })
    .index("by_appId_and_versionNumber", ["appId", "versionNumber"])
    .index("by_appId_and_status", ["appId", "status"]),
  runtimeErrors: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    appId: v.string(),
    versionId: v.optional(v.id("versions")),
    message: v.string(),
    stack: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_appId_and_createdAt", ["appId", "createdAt"]),
  pipelineRuns: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    appId: v.string(),
    boxId: v.optional(v.union(v.string(), v.null())),
    activityVersion: v.optional(v.number()),
    activityBytes: v.optional(v.number()),
    jobId: v.id("jobs"),
    prompt: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("running"),
      v.literal("failed"),
      v.literal("completed"),
    ),
    versionId: v.optional(v.id("versions")),
    submittedAt: v.number(),
    claimedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    failedAt: v.optional(v.number()),
    failureStage: v.optional(v.string()),
    failureClassification: v.optional(failureClassification),
    recoveryMode: v.optional(recoveryMode),
    recoveryParentJobId: v.optional(v.id("jobs")),
    recoveryAttempt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_appId_and_submittedAt", ["appId", "submittedAt"])
    .index("by_submittedAt", ["submittedAt"])
    .index("by_jobId", ["jobId"])
    .index("by_versionId", ["versionId"]),
  pipelineStages: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    appId: v.string(),
    runId: v.id("pipelineRuns"),
    key: v.string(),
    label: v.string(),
    sortOrder: v.number(),
    status: pipelineStageStatus,
    startedAt: v.number(),
    endedAt: v.optional(v.number()),
    durationMs: v.optional(v.number()),
    detail: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_runId_and_sortOrder", ["runId", "sortOrder"])
    .index("by_runId_and_key", ["runId", "key"])
    .index("by_appId_and_startedAt", ["appId", "startedAt"]),
  agentActivities: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    runId: v.id("pipelineRuns"),
    itemId: v.string(),
    kind: v.string(),
    label: v.string(),
    status: v.union(
      v.literal("running"),
      v.literal("completed"),
      v.literal("failed"),
    ),
    sequence: v.number(),
    revision: v.optional(v.number()),
    updatedAt: v.number(),
    detailChunks: v.number(),
  })
    .index("by_run_sequence", ["runId", "sequence"])
    .index("by_run_kind", ["runId", "kind"])
    .index("by_run_item", ["runId", "itemId"]),
  agentActivityChunks: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    runId: v.id("pipelineRuns"),
    itemId: v.string(),
    part: v.number(),
    text: v.string(),
  }).index("by_run_item_part", ["runId", "itemId", "part"]),
  artifactPurgeTasks: defineTable({
    workspaceId: v.optional(v.string()),
    machineId: v.optional(v.id("machines")),
    appId: v.string(),
    requestedAt: v.number(),
    updatedAt: v.number(),
    lastError: v.union(v.string(), v.null()),
  })
    .index("by_appId", ["appId"])
    .index("by_requestedAt", ["requestedAt"]),
});
