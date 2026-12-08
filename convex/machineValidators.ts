import { v } from "convex/values";
export const harness = v.union(
  v.literal("codex"),
  v.literal("claude-code"),
  v.literal("opencode"),
);
export const execution = v.object({
  harness,
  model: v.string(),
  connectionRevision: v.number(),
});
export const capabilities = v.object({
  codexSessionControl: v.optional(v.boolean()),
  opencodeTerminal: v.optional(v.boolean()),
  runnerUpdates: v.optional(v.boolean()),
  jobs: v.boolean(),
  appRequests: v.boolean(),
  metrics: v.boolean(),
  lifecycle: v.array(
    v.union(
      v.literal("start"),
      v.literal("stop"),
      v.literal("restart"),
      v.literal("restart-runner"),
    ),
  ),
});
export const connections = v.array(
  v.object({
    harness,
    model: v.string(),
    connectionRevision: v.number(),
    ready: v.boolean(),
  }),
);
export const updateStatus = v.object({
  message: v.optional(v.string()),
  revision: v.optional(v.number()),
  state: v.union(
    v.literal("current"),
    v.literal("available"),
    v.literal("scheduled"),
    v.literal("updating"),
    v.literal("failed"),
  ),
  availableVersion: v.optional(v.string()),
  choice: v.optional(
    v.union(v.literal("now"), v.literal("next-restart"), v.literal("later")),
  ),
});
export const runnerIdentity = {
  token: v.string(),
  machineId: v.id("machines"),
  workspaceId: v.string(),
  protocolVersion: v.number(),
};

export const features = v.array(
  v.union(v.literal("images"), v.literal("voice"), v.literal("github")),
);
export const resources = v.object({
  cpu: v.number(),
  memoryGiB: v.number(),
  diskGiB: v.number(),
});
