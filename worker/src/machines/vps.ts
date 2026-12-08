import type { MachineAdapter } from "./adapter.js";
import { machineRoute } from "../shared/machineRoute.js";

export class VpsMachineAdapter implements MachineAdapter {
  readonly provider = "vps" as const;
  readonly lifecycleActions = [];
  private endpoint: URL;
  constructor(endpoint: string) {
    this.endpoint = new URL(endpoint);
    if (
      this.endpoint.protocol !== "https:" ||
      this.endpoint.pathname !== "/" ||
      this.endpoint.search ||
      this.endpoint.hash ||
      this.endpoint.username ||
      this.endpoint.password ||
      (this.endpoint.port && this.endpoint.port !== "443")
    )
      throw new Error("Invalid VPS endpoint");
  }
  specs() {
    return { cpu: 0, memoryGiB: 0, diskGiB: 0 };
  }
  async terminalUrl(harness: "codex" | "opencode" = "codex") {
    const url = new URL(`/__softbox/${harness}-terminal/socket`, this.endpoint);
    url.protocol = "wss:";
    return url.href;
  }
  async metrics(): Promise<never> {
    throw new Error("Machine metrics unavailable");
  }
  async health(): Promise<never> {
    throw new Error("Use authenticated machine health routing");
  }
  async lifecycle(): Promise<never> {
    throw new Error("VPS power is controlled by its owner");
  }
  async route(request: { path: string; method: string }) {
    if (!(request.path === "/__softbox/request" && request.method === "POST"))
      machineRoute(request.path, request.method);
    return { url: new URL(request.path, this.endpoint), headers: {} };
  }
}
