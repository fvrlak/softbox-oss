import type { QueryCtx } from "./_generated/server";
import { authenticateMachine } from "./machineAuth";
import { ConvexError } from "convex/values";
import { assertAccountActive } from "./accountResetGuard";

export const hosted = () =>
  Boolean(process.env.SOFTBOX_ENVIRONMENT || process.env.WORKOS_CLIENT_ID);
export async function userWorkspace(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Sign in to Softbox.");
  await assertAccountActive(ctx, identity.subject);
  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_owner", (q) => q.eq("ownerId", identity.subject))
    .unique();
  if (!workspace)
    throw new ConvexError("Your workspace has not been provisioned.");
  return workspace;
}

// Legacy operation names retain their call shape, but never accept the former
// environment-wide token. Identity is resolved from a revocable machine verifier.
export async function runtimeWorkspace(
  ctx: QueryCtx,
  token: string | undefined,
) {
  const { workspace, machine } = await authenticateMachine(ctx, token);
  return { ...workspace, machineId: machine._id };
}
