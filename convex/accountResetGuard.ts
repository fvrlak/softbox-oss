import type { QueryCtx } from "./_generated/server";

export async function assertAccountActive(ctx: QueryCtx, ownerId: string) {
  const reset = await ctx.db
    .query("accountResets")
    .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
    .unique();
  if (reset)
    throw new Error(
      "This test account is being reset. Wait for the operator command to finish.",
    );
}
