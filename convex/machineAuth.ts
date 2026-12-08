import type { QueryCtx } from "./_generated/server";
import { assertAccountActive } from "./accountResetGuard";
import {
  assertProtocol,
  RUNNER_PROTOCOL,
} from "../worker/src/shared/machineProtocol";

export async function hashSecret(secret: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
export function assertHash(hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash))
    throw new Error("Expected a SHA-256 verifier.");
}
export function assertBearer(token: string) {
  // 256 random bits, generated on the machine. Prefix identifies the protocol.
  if (!/^sbm1\.[a-f0-9]{64}$/.test(token))
    throw new Error("Machine authentication required.");
}
export async function authenticateMachine(
  ctx: QueryCtx,
  token: string | undefined,
  protocolVersion = RUNNER_PROTOCOL,
) {
  assertProtocol(protocolVersion);
  assertBearer(token ?? "");
  const credentialHash = await hashSecret(token!);
  const machine = await ctx.db
    .query("machines")
    .withIndex("by_credential", (q) => q.eq("credentialHash", credentialHash))
    .unique();
  if (
    !machine ||
    machine.revokedAt !== undefined ||
    machine.connectionStatus === "revoked"
  )
    throw new Error("Machine authentication required.");
  assertProtocol(machine.protocolVersion);
  await assertAccountActive(ctx, machine.ownerId);
  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_workspace", (q) => q.eq("workspaceId", machine.workspaceId))
    .unique();
  if (
    !workspace ||
    workspace.ownerId !== machine.ownerId ||
    workspace.activeMachineId !== machine._id
  )
    throw new Error("Machine access denied.");
  return { machine, workspace };
}
export async function authenticateRunner(
  ctx: QueryCtx,
  args: {
    token: string;
    machineId: string;
    workspaceId: string;
    protocolVersion: number;
  },
) {
  const result = await authenticateMachine(
    ctx,
    args.token,
    args.protocolVersion,
  );
  if (
    result.machine._id !== args.machineId ||
    result.workspace.workspaceId !== args.workspaceId
  )
    throw new Error("Machine scope mismatch.");
  return result;
}
