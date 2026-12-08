import { performanceSample } from "../hosted/performance.js";
import { Daytona, type Sandbox } from "@daytona/sdk";
import type { LifecycleAction, MachineAdapter } from "./adapter.js";
import { machineRoute } from "../shared/machineRoute.js";
import { legacyCodexQuitScript } from "./legacyCodexQuit.js";

const portableHealth = `ids=$(docker ps -q --filter label=ai.softbox.runner-root); [ "$(echo "$ids" | wc -w)" -eq 1 ] && docker exec "$ids" node /opt/softbox/runner.mjs health`;

// Infrastructure keys stay in the hosted control plane, independently of AI keys.
export class DaytonaMachineAdapter implements MachineAdapter {
  readonly provider = "daytona" as const;
  readonly lifecycleActions = ["start", "stop", "restart"] as const;
  constructor(private readonly sandbox: Sandbox) {}
  static async connect(
    apiKey: string,
    providerRef: string,
    requestTimeoutMs?: number,
  ) {
    if (!providerRef) throw new Error("Daytona machine reference is missing.");
    return new DaytonaMachineAdapter(
      await new Daytona({
        apiKey,
        ...(requestTimeoutMs ? { requestTimeoutMs } : {}),
      }).get(providerRef),
    );
  }
  specs() {
    return {
      cpu: this.sandbox.cpu,
      memoryGiB: this.sandbox.memory,
      diskGiB: this.sandbox.disk,
    };
  }
  async health() {
    if (this.sandbox.state !== "started")
      return { state: this.sandbox.state ?? "unknown", ready: false };
    const check = await this.sandbox.process.executeCommand(
      portableHealth,
      undefined,
      undefined,
      5,
    );
    return { state: "started", ready: check.exitCode === 0 };
  }
  get state() {
    return this.sandbox.state;
  }
  async metrics() {
    return performanceSample(await this.sandbox.getMetricsLatest());
  }
  async route(request: { path: string; method: string }) {
    if (!(request.path === "/__softbox/request" && request.method === "POST"))
      machineRoute(request.path, request.method);
    if (this.sandbox.state !== "started")
      throw new Error("Machine is unavailable.");
    if (
      !request.path.startsWith("/") ||
      request.path.startsWith("//") ||
      request.path.includes("\\")
    )
      throw new Error("Invalid machine request path.");
    const preview = await this.sandbox.getPreviewLink(4173);
    const url = new URL(request.path, preview.url);
    if (url.origin !== new URL(preview.url).origin)
      throw new Error("Invalid machine request path.");
    if (!preview.token)
      throw new Error("Daytona preview authentication is unavailable.");
    return { url, headers: { "x-daytona-preview-token": preview.token } };
  }
  async terminalUrl(harness: "codex" | "opencode" = "codex") {
    if (this.sandbox.state !== "started") throw new Error("Machine is unavailable.");
    // Standard preview tokens are sandbox-wide. Browser access gets an expiring
    // signed URL bound to the runner's port instead, plus an app-scoped ticket.
    // Daytona also expires established sockets. App-ticket renewal cannot renew
    // that outer link, so use its recommended one-hour preview lifetime. Runner
    // authorization still expires after 60 seconds without a fresh app ticket.
    const signed = await this.sandbox.getSignedPreviewUrl(4173, 3600);
    const url = new URL(`/__softbox/${harness}-terminal/socket`, signed.url);
    if (url.protocol !== "https:") throw new Error("Expected secure terminal URL");
    url.protocol = "wss:";
    return url.href;
  }
  async forceQuitCodexForUpdate(machineId: string, workspaceId: string, revision: number) {
    if (this.sandbox.state !== "started") throw new Error("Machine is unavailable.");
    const script = legacyCodexQuitScript(machineId, workspaceId, revision);
    const quoted = "'" + script.replaceAll("'", "'\\''") + "'";
    const command = `ids=$(docker ps -q --filter label=ai.softbox.runner-root); [ "$(echo "$ids" | wc -w)" -eq 1 ] && docker exec "$ids" node -e ${quoted}`;
    const result = await this.sandbox.process.executeCommand(command, undefined, undefined, 20);
    if (result.exitCode !== 0) throw new Error("Could not close Codex chats. Check the update status and retry.");
    return { accepted: true };
  }
  async lifecycle(
    action: LifecycleAction,
    step: (label: string) => Promise<unknown>,
  ): Promise<"ready" | "stopped"> {
    if (!(this.lifecycleActions as readonly string[]).includes(action))
      throw new Error("Unsupported Daytona lifecycle action.");
    const sandbox = this.sandbox;
    if (action === "stop") {
      await step("Shut down machine");
      if (sandbox.state === "started") await sandbox.stop(90);
      return "stopped";
    } else {
      if (action === "restart" && sandbox.state === "started") {
        await step("Stop machine for restart");
        await sandbox.stop(90);
      }
      await step("Start machine (up to 90 seconds)");
      if (sandbox.state !== "started") await sandbox.start(90);
      await step("Check Softbox runtime");
      const health = await sandbox.process.executeCommand(
        portableHealth,
        undefined,
        undefined,
        10,
      );
      if (health.exitCode !== 0) {
        await step("Waiting for installed runner");
        let ready = false;
        for (let attempt = 0; attempt < 40; attempt++) {
          const check = await sandbox.process.executeCommand(
            portableHealth,
            undefined,
            undefined,
            5,
          );
          if (check.exitCode === 0) {
            ready = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        if (!ready)
          throw new Error(
            "The installed portable runner is unavailable. Check Docker, machine pairing and runner logs on the machine.",
          );
      }
      return "ready";
    }
  }
}
