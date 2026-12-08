import { v } from "convex/values";
export const nativeSourceValidator = v.object({
  harness: v.optional(v.union(v.literal("codex"), v.literal("opencode"))),
  captureId: v.string(), digest: v.string(), threadId: v.string(),
  turnId: v.string(), model: v.string(), connectionRevision: v.number(),
});
export async function nativeBinding(ctx: any, app: any, revision: number, harness: "codex" | "opencode" = "codex") {
  const connection = ctx.machine?.connections?.find((c: any) => c.harness === harness && c.connectionRevision === revision && c.ready);
  if (!connection) throw new Error("Native harness connection unavailable");
  // Native /model owns the actual choice. The existing machine admission check
  // uses an available connection solely to authorize this build-only operation.
  return ctx.pinExecution(app, { harness, model: connection.model, connectionRevision: revision });
}
