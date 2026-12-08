// New baseline. Future releases must keep protocol 1 available until a documented
// replacement window is published; runner software version is independent.
export const RUNNER_PROTOCOL = 1;
export const SUPPORTED_PROTOCOLS = [RUNNER_PROTOCOL] as const;
export const MACHINE_OFFLINE_AFTER_MS = 90_000;
export const PAIRING_TTL_MS = 10 * 60_000;
export type MachineProvider = "daytona" | "vps";
export type Harness = "codex" | "claude-code" | "opencode";
export type ExecutionChoice = {
  harness: Harness;
  model: string;
  connectionRevision: number;
};
export type RunnerIdentity = {
  token: string;
  workspaceId: string;
  machineId: string;
  protocolVersion: number;
};
export type MachineCapabilities = {
  codexSessionControl?: boolean;
  opencodeTerminal?: boolean;
  runnerUpdates?: boolean;
  jobs: boolean;
  appRequests: boolean;
  metrics: boolean;
  lifecycle: Array<"start" | "stop" | "restart" | "restart-runner">;
};
export type HarnessConnection = ExecutionChoice & { ready: boolean };
export type UpdateStatus = {
  message?: string;
  revision?: number;
  state: "current" | "available" | "scheduled" | "updating" | "failed";
  availableVersion?: string;
  choice?: "now" | "next-restart" | "later";
};
export type MachineHealth = {
  runnerVersion: string;
  protocolVersion: number;
  capabilities: MachineCapabilities;
  connections: HarnessConnection[];
  features?: Array<"images" | "voice" | "github">;
  resources?: { cpu: number; memoryGiB: number; diskGiB: number };
  status: "ready" | "busy" | "error";
  update: UpdateStatus;
};
export type CandidateMetadata = {
  appId: string;
  jobId: string;
  manifestUrl: string;
  backendDigest?: string;
  // Candidates remain pending health; only the existing promotion flow activates.
  runtimeHealth: "pending";
};
// Existing pipeline RPCs use this envelope; scope is derived from the verifier,
// never caller-supplied workspace/app routing data.
export type PipelineAuth = { _runtimeToken: string; _protocolVersion: number };
export type ClaimJob = PipelineAuth & { jobId: string };
export type ReportJob = PipelineAuth & {
  appId: string;
  runId: string;
  key: string;
  status: "running" | "completed" | "failed";
  detail?: string;
};
export type CompleteJob = PipelineAuth &
  Omit<CandidateMetadata, "runtimeHealth"> & {
    buildLog: string;
    stateJson: string;
    files: Array<{ path: string; content: string }>;
    iconAssetPath?: string | null;
    agentResult?: { summary: string; changed_files: string[]; notes?: string };
  };
export type AppRequest = {
  workspaceId: string;
  machineId: string;
  appId: string;
  versionId: string;
  method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
};
export function assertProtocol(version: number) {
  if (!SUPPORTED_PROTOCOLS.some((v) => v === version))
    throw new Error("Unsupported runner protocol.");
}
export function assertExecutionAvailable(
  choice: ExecutionChoice,
  connections: HarnessConnection[],
) {
  if (
    !connections.some(
      (c) =>
        c.ready &&
        c.harness === choice.harness &&
        c.model === choice.model &&
        c.connectionRevision === choice.connectionRevision,
    )
  )
    throw new Error(
      "Selected harness, model or connection revision is unavailable.",
    );
}
