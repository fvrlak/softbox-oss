import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import schema from "../../../convex/schema";
import { hashSecret } from "../../../convex/machineAuth";

const modules = import.meta.glob("../../../convex/**/*.ts");
const keys = generateKeyPairSync("ed25519");
function signed(version = "7.0.1", patch = {}) {
  const payload = JSON.stringify({
    format: 1,
    version,
    commit: "a".repeat(40),
    protocol: 1,
    metadataFormat: 1,
    controllerFormat: 1,
    architecture: "linux/amd64",
    minimumFreeBytes: 2147483648,
    runnerImage: `ghcr.io/softbox/runner@sha256:${"b".repeat(64)}`,
    toolchainImage: `ghcr.io/softbox/toolchain@sha256:${"c".repeat(64)}`,
    notes: "Release notes",
    ...patch,
  });
  return {
    payload,
    signature: sign(null, Buffer.from(payload), keys.privateKey).toString(
      "base64",
    ),
  };
}
async function fixture() {
  const t = convexTest(schema, modules);
  const token = `sbm1.${"a".repeat(64)}`;
  const machineId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("machines", {
      workspaceId: "workspace",
      ownerId: "alice",
      provider: "vps",
      endpoint: "https://machine.example.com",
      publicKeyFingerprint: "b".repeat(64),
      credentialHash: await hashSecret(token),
      credentialRevision: 1,
      runnerVersion: "7.0.0",
      protocolVersion: 1,
      capabilities: {
        jobs: true,
        appRequests: true,
        metrics: false,
        lifecycle: [],
        runnerUpdates: true,
      },
      connections: [],
      connectionStatus: "ready",
      update: { state: "current" },
      createdAt: Date.now(),
    });
    await ctx.db.insert("workspaces", {
      workspaceId: "workspace",
      ownerId: "alice",
      sandboxId: "",
      connectionRevision: 0,
      activeMachineId: id,
    });
    await ctx.db.insert("workspaces", {
      workspaceId: "other",
      ownerId: "bob",
      sandboxId: "",
      connectionRevision: 0,
    });
    return id;
  });
  const owner = t.withIdentity({ subject: "alice" });
  const releaseId = await t.mutation("runnerUpdates:publish" as any, signed());
  const choice = (value: string) =>
    owner.mutation("runnerUpdates:choose" as any, {
      machineId,
      releaseId,
      choice: value,
    });
  const heartbeat = (
    update: Record<string, unknown>,
    runnerVersion = "7.0.0",
    protocolVersion = 1,
  ) =>
    t.mutation("machines:heartbeat" as any, {
      token,
      machineId,
      workspaceId: "workspace",
      protocolVersion,
      runnerVersion,
      capabilities: {
        jobs: true,
        appRequests: true,
        metrics: false,
        lifecycle: [],
        ...(runnerVersion.startsWith("7.") ? { runnerUpdates: true } : {}),
      },
      connections: [],
      status: "ready",
      update,
    });
  return { t, token, machineId, owner, releaseId, choice, heartbeat };
}

describe("runner release control plane", () => {
  it("publication advertises immutable versions without choosing or updating a machine", async () => {
    const f = await fixture();
    const state = await f.owner.query("runnerUpdates:status" as any, {
      machineId: f.machineId,
    });
    expect(state.available.version).toBe("7.0.1");
    expect(state.request).toBeNull();
    expect(state.status.state).toBe("current");
    expect(await f.t.mutation("runnerUpdates:publish" as any, signed())).toBe(
      f.releaseId,
    );
    await expect(
      f.t.mutation(
        "runnerUpdates:publish" as any,
        signed("7.0.1", { notes: "changed" }),
      ),
    ).rejects.toThrow("immutable");
  });
  it("enforces workspace ownership, capabilities and revoked machine authentication", async () => {
    const f = await fixture();
    await expect(
      f.t
        .withIdentity({ subject: "bob" })
        .mutation("runnerUpdates:choose" as any, {
          machineId: f.machineId,
          releaseId: f.releaseId,
          choice: "now",
        }),
    ).rejects.toThrow("denied");
    await expect(
      f.t.query("runnerUpdates:desired" as any, {
        token: `sbm1.${"f".repeat(64)}`,
      }),
    ).rejects.toThrow();
    await f.t.run(async (ctx) => {
      const machine = (await ctx.db.get(f.machineId))!;
      await ctx.db.patch(f.machineId, {
        capabilities: { ...machine.capabilities, runnerUpdates: false },
      });
    });
    await expect(f.choice("now")).rejects.toThrow("controller");
    await f.t.run((ctx) =>
      ctx.db.patch(f.machineId, { revokedAt: Date.now() }),
    );
    await expect(
      f.t.query("runnerUpdates:desired" as any, { token: f.token }),
    ).rejects.toThrow();
  });
  it("retains owner choices across delayed heartbeats and revision-checks activation", async () => {
    const f = await fixture();
    expect(await f.choice("now")).toEqual({ revision: 1 });
    expect(await f.choice("later")).toEqual({ revision: 2 });
    await f.heartbeat({ state: "current" });
    const desired = await f.t.query("runnerUpdates:desired" as any, {
      token: f.token,
    });
    expect(desired.choice).toBe("later");
    expect(desired.revision).toBe(2);
    await expect(
      f.t.mutation("runnerUpdates:beginActivation" as any, {
        token: f.token,
        revision: 1,
      }),
    ).rejects.toThrow("changed");
    expect(
      (
        await f.owner.query("runnerUpdates:status" as any, {
          machineId: f.machineId,
        })
      ).status.choice,
    ).toBe("later");
  });
  it("locks choice only during activation and unlocks after matching recovery report", async () => {
    const f = await fixture();
    await f.choice("now");
    await f.t.mutation("runnerUpdates:beginActivation" as any, {
      token: f.token,
      revision: 1,
    });
    await f.heartbeat({ state: "scheduled", revision: 1 });
    await expect(f.choice("later")).rejects.toThrow("recovery");
    await f.heartbeat({ state: "failed", revision: 0 });
    await expect(f.choice("later")).rejects.toThrow("recovery");
    await f.heartbeat({ state: "failed", revision: 1 });
    await f.t.run(async (ctx) => {
      const machine = (await ctx.db.get(f.machineId))!;
      await ctx.db.patch(f.machineId, {
        capabilities: { ...machine.capabilities, runnerUpdates: true },
      });
    });
    await f.choice("later");
    expect(
      (await f.t.query("runnerUpdates:desired" as any, { token: f.token }))
        .revision,
    ).toBe(2);
  });
  it("retains protocol-1 compatibility for earlier runners across two advertised releases", async () => {
    const f = await fixture();
    await f.t.mutation("runnerUpdates:publish" as any, signed("7.0.2"));
    await f.heartbeat({ state: "current" }, "6.0.0-phase6");
    const status = await f.owner.query("runnerUpdates:status" as any, {
      machineId: f.machineId,
    });
    expect(status.releases).toHaveLength(2);
    expect(status.supported).toBe(false);
    expect(status.available.version).toBe("7.0.2");
    await expect(f.heartbeat({ state: "current" }, "8.0.0", 2)).rejects.toThrow(
      "Unsupported",
    );
  });
});
