"use node";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { Daytona } from "@daytona/sdk";
import { decryptSecret } from "../worker/src/hosted/secrets";
import { deleteResetResource } from "../worker/src/machines/resetDaytona";

const refs = (internal as any).accountReset;
export const next = internalAction({
  args: {
    ownerId: v.string(),
    email: v.string(),
    environment: v.string(),
    encryptedOverride: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ done: boolean; deleted?: string }> => {
    const { encryptedOverride, ...target } = args;
    const context = await ctx.runQuery(refs.externalContext, target);
    if (!context) throw new Error("No external reset is active.");
    if (!context.sandbox && !context.snapshot) return { done: true };
    try {
      const encryptedSecret = encryptedOverride ?? context.encryptedSecret;
      if (!encryptedSecret) throw new Error("Missing key");
      const key = decryptSecret(
        encryptedSecret,
        process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!,
        {
          environment: args.environment,
          ownerId: args.ownerId,
          provider: "daytona",
        },
      );
      const client = new Daytona({ apiKey: key, requestTimeoutMs: 30000 });
      await deleteResetResource(
        client,
        context.sandbox,
        context.snapshot,
        async (sandboxId) => {
          await ctx.runQuery(refs.verifySandbox, { ...target, sandboxId });
        },
      );
    } catch {
      // Never publish SDK exceptions: they can contain authorization headers.
      throw new Error(
        "Daytona cleanup failed. Records and the reset lock were retained. Verify the account's saved Daytona key and provider resource status, then rerun the same command.",
      );
    }
    const reference = context.sandbox?.reference ?? context.snapshot;
    await ctx.runMutation(refs.externalComplete, {
      ...target,
      reference,
      kind: context.sandbox ? "sandbox" : "snapshot",
    });
    return { done: false, deleted: reference };
  },
});
