import { internalMutation, mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { authenticateMachine } from "./machineAuth";
import { userWorkspace } from "./ownership";
import {
  runnerReleaseSchema,
  signedReleaseSchema,
} from "../worker/src/shared/runnerRelease";

// Publication only advertises a release. It cannot choose or activate an update.
export const publish = internalMutation({
  args: { payload: v.string(), signature: v.string() },
  handler: async (ctx, args) => {
    signedReleaseSchema.parse(args);
    const release = runnerReleaseSchema.parse(JSON.parse(args.payload));
    const previous = await ctx.db
      .query("runnerReleases")
      .withIndex("by_version", (q) => q.eq("version", release.version))
      .unique();
    if (previous) {
      if (
        previous.payload !== args.payload ||
        previous.signature !== args.signature
      )
        throw new Error("Published runner versions are immutable.");
      return previous._id;
    }
    return ctx.db.insert("runnerReleases", {
      ...args,
      version: release.version,
      publishedAt: Date.now(),
    });
  },
});
export const status = query({
  args: { machineId: v.id("machines") },
  handler: async (ctx, args) => {
    const workspace = await userWorkspace(ctx);
    const machine = await ctx.db.get(args.machineId);
    if (
      !machine ||
      machine._id !== workspace.activeMachineId ||
      machine.revokedAt
    )
      throw new Error("Machine access denied.");
    const releases = await ctx.db
      .query("runnerReleases")
      .order("desc")
      .take(20);
    const latest = releases[0];
    return {
      available:
        latest && latest.version !== machine.runnerVersion
          ? {
              id: latest._id,
              ...runnerReleaseSchema.parse(JSON.parse(latest.payload)),
            }
          : null,
      request: machine.updateRequest ?? null,
      status: machine.update,
      releases: releases.map((release) => ({
        id: release._id,
        ...runnerReleaseSchema.parse(JSON.parse(release.payload)),
      })),
      supported: machine.capabilities.runnerUpdates === true,
    };
  },
});
// Release descriptors contain no secrets. Used to promote identical artifacts
// after staging acceptance, never to resolve machine endpoints or credentials.
export const published = query({
  args: { version: v.string() },
  handler: async (ctx, args) => {
    const release = await ctx.db
      .query("runnerReleases")
      .withIndex("by_version", (q) => q.eq("version", args.version))
      .unique();
    return release
      ? { payload: release.payload, signature: release.signature }
      : null;
  },
});
export const choose = mutation({
  args: {
    machineId: v.id("machines"),
    releaseId: v.id("runnerReleases"),
    choice: v.union(
      v.literal("now"),
      v.literal("next-restart"),
      v.literal("later"),
    ),
  },
  handler: async (ctx, args) => {
    const workspace = await userWorkspace(ctx);
    const machine = await ctx.db.get(args.machineId);
    if (
      !machine ||
      machine._id !== workspace.activeMachineId ||
      machine.revokedAt
    )
      throw new Error("Machine access denied.");
    if (!machine.capabilities.runnerUpdates)
      throw new Error("Install the update controller on this machine first.");
    if (machine.activationRevision !== undefined)
      throw new Error("Wait for activation or recovery to finish.");
    const release = await ctx.db.get(args.releaseId);
    if (!release) throw new Error("Release unavailable.");
    const revision = (machine.updateRequest?.revision ?? 0) + 1;
    await ctx.db.patch(machine._id, {
      updateRequest: { releaseId: release._id, choice: args.choice, revision },
      update: {
        state: args.choice === "later" ? "available" : "scheduled",
        availableVersion: release.version,
        choice: args.choice,
      },
    });
    return { revision };
  },
});
export const desired = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { machine } = await authenticateMachine(ctx, token);
    if (!machine.updateRequest) return null;
    const release = await ctx.db.get(machine.updateRequest.releaseId);
    return release
      ? {
          ...machine.updateRequest,
          payload: release.payload,
          signature: release.signature,
        }
      : null;
  },
});
export const beginActivation = mutation({
  args: { token: v.string(), revision: v.number() },
  handler: async (ctx, args) => {
    const { machine } = await authenticateMachine(ctx, args.token);
    if (
      !machine.updateRequest ||
      machine.updateRequest.revision !== args.revision ||
      machine.updateRequest.choice === "later"
    )
      throw new Error("Update choice changed; activation denied.");
    await ctx.db.patch(machine._id, {
      activationRevision: args.revision,
      update: { ...machine.update, state: "updating", revision: args.revision },
    });
  },
});
