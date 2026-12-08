import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "../../../convex/schema";
import { resetTables } from "../../src/shared/accountReset";
import { hashSecret } from "../../../convex/machineAuth";
import { Daytona } from "@daytona/sdk";
import { encryptSecret } from "../../src/hosted/secrets";
const modules = {
  "../../../convex/accountResetProvider.ts": () =>
    import("../../../convex/accountResetProvider"),
  "../../../convex/accountReset.ts": () =>
    import("../../../convex/accountReset"),
  "../../../convex/connections.ts": () => import("../../../convex/connections"),
  "../../../convex/machines.ts": () => import("../../../convex/machines"),
  "../../../convex/daytonaSetup.ts": () =>
    import("../../../convex/daytonaSetup"),
  "../../../convex/_generated/server.js": () =>
    import("../../../convex/_generated/server.js"),
};
const target = {
  ownerId: "user_test",
  email: "test-account@example.invalid",
  environment: "production",
};
beforeEach(() => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "production");
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
async function fixture() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    for (const ownerId of [target.ownerId, "user_other"]) {
      const workspaceId = `workspace:${ownerId}`;
      const machineId = await ctx.db.insert("machines", {
        ownerId,
        workspaceId,
        provider: "daytona",
        providerRef: `sandbox-${ownerId}`,
        publicKeyFingerprint: "a".repeat(64),
        runnerVersion: "1.0.0",
        protocolVersion: 1,
        capabilities: {
          jobs: true,
          appRequests: true,
          metrics: true,
          lifecycle: ["start", "stop", "restart"],
        },
        connections: [],
        credentialHash: await hashSecret(`sbm1.${"1".repeat(64)}`),
        credentialRevision: 1,
        connectionStatus: "ready",
        update: { state: "current" },
        createdAt: Date.now(),
      });
      await ctx.db.insert("workspaces", {
        ownerId,
        workspaceId,
        sandboxId: `sandbox-${ownerId}`,
        activeMachineId: machineId,
        connectionRevision: 1,
      });
      await ctx.db.insert("connections", {
        ownerId,
        provider: "daytona",
        encryptedSecret: "never-print-this",
        revision: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("apps", {
        workspaceId,
        machineId,
        appId: `app-${ownerId}`,
        name: "Test app",
        currentStateJson: "{}",
        lastBuildError: null,
        lastRuntimeError: null,
        updatedAt: 1,
      });
      await ctx.db.insert("appFiles", {
        workspaceId,
        machineId,
        appId: `app-${ownerId}`,
        path: "src/main.ts",
        content: "private",
        updatedAt: 1,
      });
      await ctx.db.insert("jobs", {
        workspaceId,
        machineId,
        appId: `app-${ownerId}`,
        prompt: "private",
        status: "running",
        submittedAt: 1,
      });
      await ctx.db.insert("machineCredentialHistory", {
        machineId,
        credentialHash: "c".repeat(64),
        createdAt: 1,
      });
      await ctx.db.insert("securityEvents", {
        ownerId,
        action: "fixture",
        createdAt: 1,
      });
    }
  });
  return t;
}
async function begin(t: any, deleteLogin = false) {
  const plan = await t.query("accountReset:preview", target);
  await t.mutation("accountReset:begin", {
    ...target,
    fingerprint: plan.fingerprint,
    deleteLogin,
  });
}
async function clean(t: any) {
  await t.mutation("accountReset:externalComplete", {
    ...target,
    reference: "sandbox-user_test",
    kind: "sandbox",
  });
  for (let i = 0; i < 100; i++) {
    const result = await t.mutation("accountReset:clearBatch", target);
    if (result.phase === "login") return;
  }
  throw new Error("Cleanup did not finish");
}

it("covers every tenant table while retaining audit and global release records", () => {
  expect(
    Object.keys(schema.tables)
      .filter(
        (name) =>
          !["accountResets", "securityEvents", "runnerReleases"].includes(name),
      )
      .sort(),
  ).toEqual([...resetTables].sort());
});
it("previews only the selected owner and does not expose stored credentials", async () => {
  const t = await fixture();
  const plan = await t.query("accountReset:preview" as any, target);
  expect(plan.counts.apps).toBe(1);
  expect(plan.counts.machineCredentialHistory).toBe(1);
  expect(plan.sandboxes).toEqual([{ reference: "sandbox-user_test" }]);
  expect(JSON.stringify(plan)).not.toContain("never-print-this");
  expect(await t.run((ctx) => ctx.db.query("accountResets").collect())).toEqual(
    [],
  );
});
it("rejects an environment mismatch, a non-test email, and resource changes since preview", async () => {
  const t = await fixture();
  await expect(
    t.query("accountReset:preview" as any, {
      ...target,
      environment: "staging",
    }),
  ).rejects.toThrow("environment");
  await expect(
    t.query("accountReset:preview" as any, {
      ...target,
      email: "owner@example.invalid",
    }),
  ).rejects.toThrow("designated test");
  const plan = await t.query("accountReset:preview" as any, target);
  await t.run((ctx) =>
    ctx.db.insert("operationalUsage", {
      workspaceId: "workspace:user_test",
      key: "test",
      bucket: 1,
      value: 1,
      expiresAt: 2,
    }),
  );
  await expect(
    t.mutation("accountReset:begin" as any, {
      ...target,
      fingerprint: plan.fingerprint,
      deleteLogin: false,
    }),
  ).rejects.toThrow("changed");
});
it("blocks a sandbox shared with another account before taking any reset lock", async () => {
  const t = await fixture();
  await t.run(async (ctx) => {
    const other = await ctx.db
      .query("machines")
      .filter((q) => q.eq(q.field("ownerId"), "user_other"))
      .unique();
    await ctx.db.patch(other!._id, { providerRef: "sandbox-user_test" });
  });
  await expect(t.query("accountReset:preview" as any, target)).rejects.toThrow(
    "another account",
  );
  expect(await t.run((ctx) => ctx.db.query("accountResets").collect())).toEqual(
    [],
  );
});
it("blocks unsupported VPS deletion and running provisioning without changing records", async () => {
  const t = await fixture();
  await t.run(async (ctx) => {
    const machine = await ctx.db
      .query("machines")
      .filter((q) => q.eq(q.field("ownerId"), target.ownerId))
      .unique();
    await ctx.db.patch(machine!._id, { provider: "vps" });
  });
  const plan = await t.query("accountReset:preview" as any, target);
  expect(plan.blockers.join(" ")).toContain("VPS");
  await expect(begin(t)).rejects.toThrow("VPS");
  expect(await t.run((ctx) => ctx.db.query("accountResets").collect())).toEqual(
    [],
  );
});
it("locks writes, revokes credentials, and preserves rows until external cleanup succeeds", async () => {
  const t = await fixture();
  await begin(t);
  const owner = t.withIdentity({ subject: target.ownerId });
  await expect(owner.mutation("machines:provision" as any, {})).rejects.toThrow(
    "being reset",
  );
  await expect(
    owner.mutation("connections:save" as any, {
      token: "server",
      provider: "daytona",
      encryptedSecret: "new",
    }),
  ).rejects.toThrow("being reset");
  await expect(
    owner.mutation("daytonaSetup:request" as any, {}),
  ).rejects.toThrow("being reset");
  await expect(
    t.mutation("accountReset:clearBatch" as any, target),
  ).rejects.toThrow("External cleanup");
  const machine = await t.run((ctx) =>
    ctx.db
      .query("machines")
      .filter((q) => q.eq(q.field("ownerId"), target.ownerId))
      .unique(),
  );
  expect(machine?.connectionStatus).toBe("revoked");
  expect(await t.run((ctx) => ctx.db.query("apps").collect())).toHaveLength(2);
  const resume = await t.query("accountReset:preview" as any, target);
  expect(resume.resume).toBe(true);
  await expect(
    t.mutation("accountReset:begin" as any, {
      ...target,
      fingerprint: "",
      deleteLogin: true,
    }),
  ).rejects.toThrow("original");
});
it("deletes all selected account records and allows onboarding again while preserving the other owner", async () => {
  const t = await fixture();
  await begin(t);
  await clean(t);
  await t.mutation("accountReset:finish" as any, target);
  for (const table of resetTables) {
    const remaining = await t.run((ctx) => ctx.db.query(table).collect());
    expect(JSON.stringify(remaining)).not.toContain("user_test");
  }
  const apps = await t.run((ctx) => ctx.db.query("apps").collect());
  expect(apps).toHaveLength(1);
  expect(apps[0].workspaceId).toBe("workspace:user_other");
  expect(
    await t.run((ctx) => ctx.db.query("securityEvents").collect()),
  ).toHaveLength(4);
  const owner = t.withIdentity({ subject: target.ownerId });
  expect(await owner.mutation("machines:provision" as any, {})).toBe(
    "workspace:user_test",
  );
});
it("retains a tombstone after full purge so an old JWT cannot recreate the deleted identity", async () => {
  const t = await fixture();
  await begin(t, true);
  await clean(t);
  await t.mutation("accountReset:finish" as any, target);
  await expect(
    t
      .withIdentity({ subject: target.ownerId })
      .mutation("machines:provision" as any, {}),
  ).rejects.toThrow("being reset");
  const reset = await t.query("accountReset:preview" as any, target);
  expect(reset.phase).toBe("done");
});

it("does not leak SDK credentials or advance cleanup after a provider authentication failure", async () => {
  const t = await fixture();
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");
  vi.stubEnv("SOFTBOX_CONNECTION_ENCRYPTION_KEY", encryptionKey);
  await t.run(async (ctx) => {
    const connection = await ctx.db
      .query("connections")
      .withIndex("by_owner_provider", (q) =>
        q.eq("ownerId", target.ownerId).eq("provider", "daytona"),
      )
      .unique();
    await ctx.db.patch(connection!._id, {
      encryptedSecret: encryptSecret("daytona-test-secret", encryptionKey, {
        environment: target.environment,
        ownerId: target.ownerId,
        provider: "daytona",
      }),
    });
  });
  vi.spyOn(Daytona.prototype, "get").mockRejectedValueOnce(
    new Error("Invalid credentials: Bearer daytona-test-secret"),
  );
  await begin(t);
  let message = "";
  try {
    await t.action("accountResetProvider:next" as any, target);
  } catch (error) {
    message = String(error);
  }
  expect(message).toContain("Daytona cleanup failed");
  expect(message).not.toContain("daytona-test-secret");
  const reset = await t.query("accountReset:preview" as any, target);
  expect(reset.phase).toBe("external");
  expect(reset.sandboxes).toEqual([{ reference: "sandbox-user_test" }]);
  expect(await t.run((ctx) => ctx.db.query("apps").collect())).toHaveLength(2);
});

it("cleans more than one batch without deleting the other account's records", async () => {
  const t = await fixture();
  await t.run(async (ctx) => {
    for (let i = 0; i < 205; i++)
      await ctx.db.insert("appFiles", {
        workspaceId: "workspace:user_test",
        appId: "app-user_test",
        path: `file-${i}`,
        content: "private",
        updatedAt: 1,
      });
  });
  await begin(t);
  await clean(t);
  const files = await t.run((ctx) => ctx.db.query("appFiles").collect());
  expect(files).toHaveLength(1);
  expect(files[0].workspaceId).toBe("workspace:user_other");
});

it("refuses to start while a provider setup is running", async () => {
  const t = await fixture();
  await t.run((ctx) =>
    ctx.db.insert("daytonaSetups", {
      workspaceId: "workspace:user_test",
      ownerId: target.ownerId,
      state: "running",
      phase: "creating",
      generation: 1,
      lease: 0,
      leaseUntil: 0,
      startedAt: 1,
      message: "Creating",
    }),
  );
  const plan = await t.query("accountReset:preview" as any, target);
  expect(plan.blockers.join(" ")).toContain("provisioning");
  await expect(begin(t)).rejects.toThrow("provisioning");
  expect(await t.run((ctx) => ctx.db.query("accountResets").collect())).toEqual(
    [],
  );
});
