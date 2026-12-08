import { ConvexHttpClient } from "convex/browser";
import { randomBytes, createHash } from "node:crypto";
import type { MachineHealth, RunnerIdentity } from "../shared/machineProtocol";
import { RUNNER_PROTOCOL } from "../shared/machineProtocol";
export function newMachineToken() {
  return `sbm1.${randomBytes(32).toString("hex")}`;
}
export function secretVerifier(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// Only a machine credential, never a deployment/admin token, enters this client.
export class MachineClient {
  readonly convex: ConvexHttpClient;
  constructor(
    url: string,
    readonly identity: RunnerIdentity,
  ) {
    this.convex = new ConvexHttpClient(url);
  }
  async heartbeat(health: Omit<MachineHealth, "protocolVersion">) {
    return this.convex.mutation("machines:heartbeat" as any, {
      ...this.identity,
      ...health,
    });
  }
  async rotate(nextToken: string) {
    return this.convex.mutation("machines:rotateCredential" as any, {
      ...this.identity,
      nextCredentialHash: secretVerifier(nextToken),
    });
  }
  static async redeem(
    url: string,
    code: string,
    token: string,
    publicKeyFingerprint: string,
    runnerVersion: string,
  ): Promise<RunnerIdentity> {
    const client = new ConvexHttpClient(url);
    const result = await client.mutation("machines:redeemPairing" as any, {
      code,
      credentialHash: secretVerifier(token),
      publicKeyFingerprint,
      runnerVersion,
      protocolVersion: RUNNER_PROTOCOL,
    });
    return { ...result, token };
  }
}
