import { bindTestMachines } from "./machineFixture";
import { convexTest } from "convex-test";
import { beforeEach, expect, it, vi } from "vitest";
import schema from "../../../convex/schema";
import { internal } from "../../../convex/_generated/api";

const sandbox = vi.hoisted(() => ({
  state: "started",
  cpu: 2,
  memory: 4,
  disk: 20,
  stop: vi.fn(),
  start: vi.fn(),
  process: {
    executeCommand: vi.fn(),
    createSession: vi.fn(),
    executeSessionCommand: vi.fn(),
    getSessionCommand: vi.fn(),
    getSessionCommandLogs: vi.fn(),
  },
}));
vi.mock("@daytona/sdk", () => ({
  Daytona: class {
    async get() {
      return sandbox;
    }
  },
}));
vi.mock("../../../worker/src/hosted/secrets", () => ({
  decryptSecret: () => "test-private-daytona-key",
}));
const modules = {
  "../../../convex/workspaceOperations.ts": () =>
    import("../../../convex/workspaceOperations"),
  "../../../convex/workspaceControl.ts": () =>
    import("../../../convex/workspaceControl"),
  "../../../convex/_generated/server.js": () =>
    import("../../../convex/_generated/server.js"),
};
beforeEach(() => {
  vi.resetAllMocks();
  sandbox.state = "started";
  sandbox.stop.mockImplementation(async () => {
    sandbox.state = "stopped";
  });
  sandbox.start.mockImplementation(async () => {
    sandbox.state = "started";
  });
  sandbox.process.executeCommand.mockResolvedValue({ exitCode: 0 });
});
it.each([false, true])(
  "restarts in order and records failures (stop fails: %s)",
  async (fails) => {
    const t = convexTest(schema, modules);
    const id = await t.run(async (ctx) => {
      await ctx.db.insert("connections", {
        ownerId: "owner",
        provider: "daytona",
        encryptedSecret: "encrypted",
        revision: 1,
        updatedAt: 0,
      });
      return ctx.db.insert("workspaces", {
        workspaceId: "workspace",
        ownerId: "owner",
        sandboxId: "sandbox",
        connectionRevision: 0,
        operation: "restart:test",
        runtimeStatus: "restarting",
      });
    });
    if (fails)
      sandbox.stop.mockRejectedValueOnce(
        new Error(
          "Provider rejected test-private-daytona-key; Authorization: Bearer private-token",
        ),
      );
    sandbox.start.mockImplementationOnce(async () => {
      // Specifications must be published before waiting for startup to finish.
      const owner = t.withIdentity({ subject: "owner" });
      const state = await owner.query("workspaceControl:status" as any, {});
      expect(state.machineSpecs).toEqual({ cpu: 2, memoryGiB: 4, diskGiB: 20 });
      expect(state.status).toBe("restarting");
      sandbox.state = "started";
    });
    await bindTestMachines(t);
  await t.action(internal.workspaceOperations.run, {
      workspaceId: "workspace",
      operation: "restart:test",
      action: "restart",
    });
    const workspace = await t.run((ctx) => ctx.db.get(id));
    expect(workspace?.runtimeStatus).toBe(fails ? "error" : "ready");
    expect(workspace?.operation).toBeUndefined();
    expect(workspace?.machineSpecs).toEqual({
      cpu: 2,
      memoryGiB: 4,
      diskGiB: 20,
    });
    expect(sandbox.stop).toHaveBeenCalledOnce();
    if (fails) {
      expect(workspace?.powerLog?.at(-1)).toMatchObject({
        label: "Stop machine for restart",
        state: "error",
      });
      expect(workspace?.powerLog?.at(-1)?.detail).toContain(
        "Provider rejected",
      );
      expect(JSON.stringify(workspace?.powerLog)).not.toContain(
        "test-private-daytona-key",
      );
      expect(JSON.stringify(workspace?.powerLog)).not.toContain(
        "private-token",
      );
      expect(sandbox.start).not.toHaveBeenCalled();
    } else {
      expect(workspace?.powerLog?.every((entry) => entry.state === "ok")).toBe(
        true,
      );
      expect(workspace?.powerLog?.map((entry) => entry.label)).toContain(
        "Check Softbox runtime",
      );
      expect(sandbox.start).toHaveBeenCalledOnce();
      expect(sandbox.stop.mock.invocationCallOrder[0]).toBeLessThan(
        sandbox.start.mock.invocationCallOrder[0],
      );
      expect(sandbox.start.mock.invocationCallOrder[0]).toBeLessThan(
        sandbox.process.executeCommand.mock.invocationCallOrder[0],
      );
    }
  },
);

it("reports portable runner failure without launching the retired runtime", async () => {
  const t = convexTest(schema, modules);
  const id = await t.run(async (ctx) => {
    await ctx.db.insert("connections", {
      ownerId: "owner",
      provider: "daytona",
      encryptedSecret: "encrypted",
      revision: 1,
      updatedAt: 0,
    });
    return ctx.db.insert("workspaces", {
      workspaceId: "workspace",
      ownerId: "owner",
      sandboxId: "sandbox",
      connectionRevision: 0,
      operation: "start:test",
    });
  });
  sandbox.process.executeCommand.mockResolvedValueOnce({ exitCode: 7 }).mockRejectedValueOnce(new Error("Installed runner unavailable. token=test-private-daytona-key"));
  await bindTestMachines(t);
  await t.action(internal.workspaceOperations.run, {
    workspaceId: "workspace",
    operation: "start:test",
    action: "start",
  });
  const workspace = await t.run((ctx) => ctx.db.get(id));
  expect(workspace?.runtimeStatus).toBe("error");
  expect(workspace?.powerLog?.at(-1)?.detail).toContain(
    "Installed runner unavailable.",
  );
  expect(workspace?.powerLog?.at(-1)?.detail).not.toContain(
    "test-private-daytona-key",
  );
  expect(sandbox.process.executeCommand).toHaveBeenCalledTimes(2);
  expect(sandbox.process.executeSessionCommand).not.toHaveBeenCalled();
});

it("rejects specifications from an expired power operation", async () => {
  const t = convexTest(schema, modules);
  const id = await t.run((ctx) =>
    ctx.db.insert("workspaces", {
      workspaceId: "workspace",
      ownerId: "owner",
      sandboxId: "sandbox",
      connectionRevision: 0,
      operation: "start:new",
    }),
  );
  await expect(
    t.mutation(internal.workspaceControl.recordMachineSpecs, {
      workspaceId: "workspace",
      operation: "start:old",
      machineSpecs: { cpu: 2, memoryGiB: 4, diskGiB: 20 },
    }),
  ).rejects.toThrow("Operation expired");
  expect((await t.run((ctx) => ctx.db.get(id)))?.machineSpecs).toBeUndefined();
});
