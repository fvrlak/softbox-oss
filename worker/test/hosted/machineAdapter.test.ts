import { describe, expect, it, vi } from "vitest";
import { DaytonaMachineAdapter } from "../../src/machines/daytona";
function adapter(state = "started") {
  const sandbox = {
    state,
    cpu: 2,
    memory: 4,
    disk: 10,
    process: { executeCommand: vi.fn().mockResolvedValue({ exitCode: 0 }) },
    getMetricsLatest: vi
      .fn()
      .mockResolvedValue({
        timestamp: new Date("2026-09-23T00:00:00Z"),
        cpuUsedPct: 10,
        cpuCount: 2,
        memUsed: 1,
        memTotal: 2,
        memCache: 0,
        diskUsed: 1,
        diskTotal: 2,
      }),
    getPreviewLink: vi.fn().mockResolvedValue({
      url: "https://private.preview.example",
      token: "private-preview-token",
    }),
    getSignedPreviewUrl: vi.fn().mockResolvedValue({
      url: "https://4173-signed.preview.example",
    }),
    start: vi.fn(),
    stop: vi.fn(),
  };
  return { sandbox, machine: new DaytonaMachineAdapter(sandbox as any) };
}
describe("Daytona machine adapter", () => {
  it("keeps chat on a port-scoped hourly link without exposing sandbox-wide access", async () => {
    const { machine, sandbox } = adapter();
    await expect(machine.terminalUrl()).resolves.toBe(
      "wss://4173-signed.preview.example/__softbox/codex-terminal/socket",
    );
    expect(sandbox.getSignedPreviewUrl).toHaveBeenCalledWith(4173, 3600);
    expect(sandbox.getPreviewLink).not.toHaveBeenCalled();
    sandbox.getSignedPreviewUrl.mockResolvedValueOnce({ url: "http://insecure.example" });
    await expect(machine.terminalUrl()).rejects.toThrow("secure terminal URL");
    const stopped = adapter("stopped");
    await expect(stopped.machine.terminalUrl()).rejects.toThrow("unavailable");
    expect(stopped.sandbox.getSignedPreviewUrl).not.toHaveBeenCalled();
    expect(stopped.sandbox.start).not.toHaveBeenCalled();
  });
  it("runs the legacy quit command only on a running machine and surfaces failures", async () => {
    const { machine, sandbox } = adapter();
    await expect(machine.forceQuitCodexForUpdate("machine", "workspace", 4)).resolves.toEqual({ accepted: true });
    const command = sandbox.process.executeCommand.mock.calls[0][0] as string;
    expect(command).toContain("docker exec");
    expect(command).toContain("ai.softbox.runner-root");
    sandbox.process.executeCommand.mockResolvedValueOnce({ exitCode: 1 });
    await expect(machine.forceQuitCodexForUpdate("machine", "workspace", 4)).rejects.toThrow("Could not close");
    const stopped = adapter("stopped");
    await expect(stopped.machine.forceQuitCodexForUpdate("machine", "workspace", 4)).rejects.toThrow("unavailable");
    expect(stopped.sandbox.process.executeCommand).not.toHaveBeenCalled();
  });
  it("uses the authenticated preview and allocated resources without waking the machine", async () => {
    const { machine, sandbox } = adapter();
    expect(machine.specs()).toEqual({ cpu: 2, memoryGiB: 4, diskGiB: 10 });
    expect(await machine.health()).toEqual({ state: "started", ready: true });
    expect(await machine.metrics()).toMatchObject({
      cpuPercent: 10,
      cpuCores: 2,
      sampledAt: "2026-09-23T00:00:00.000Z",
    });
    const route = await machine.route({
      path: "/artifacts/apps/app_test/v1/manifest.json",
      method: "GET",
    });
    expect(route.url.href).toBe(
      "https://private.preview.example/artifacts/apps/app_test/v1/manifest.json",
    );
    expect(route.headers).toEqual({
      "x-daytona-preview-token": "private-preview-token",
    });
    expect(sandbox.start).not.toHaveBeenCalled();
  });
  it("rejects unsafe targets, missing preview authentication, unavailable routes and unsupported lifecycle actions", async () => {
    const { machine, sandbox } = adapter();
    for (const path of [
      "https://other.example/x",
      "//other.example/x",
      "/\\other.example/x",
    ])
      await expect(machine.route({ path, method: "GET" })).rejects.toThrow(
        "Invalid",
      );
    sandbox.getPreviewLink.mockResolvedValueOnce({
      url: "https://private.preview.example",
    } as any);
    await expect(
      machine.route({ path: "/healthz", method: "GET" }),
    ).rejects.toThrow("authentication");
    await expect(
      machine.lifecycle("restart-runner", async () => {}),
    ).rejects.toThrow("Unsupported");
    const stopped = adapter("stopped");
    expect(await stopped.machine.health()).toEqual({
      state: "stopped",
      ready: false,
    });
    await expect(
      stopped.machine.route({ path: "/healthz", method: "GET" }),
    ).rejects.toThrow("unavailable");
    expect(stopped.sandbox.process.executeCommand).not.toHaveBeenCalled();
    expect(stopped.sandbox.start).not.toHaveBeenCalled();
  });
});
