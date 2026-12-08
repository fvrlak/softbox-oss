import type { PerformanceSample } from "../shared/performance";
import type {
  AppRequest,
  MachineCapabilities,
  MachineProvider,
} from "../shared/machineProtocol";
export type LifecycleAction = MachineCapabilities["lifecycle"][number];
export type MachineSpecs = { cpu: number; memoryGiB: number; diskGiB: number };
export type RouteTarget = { url: URL; headers: Record<string, string> };
export interface MachineAdapter {
  readonly provider: MachineProvider;
  readonly lifecycleActions: readonly LifecycleAction[];
  health(): Promise<{ state: string; ready: boolean }>;
  specs(): MachineSpecs;
  metrics(): Promise<PerformanceSample>;
  route(request: Pick<AppRequest, "path" | "method">): Promise<RouteTarget>;
  lifecycle(
    action: LifecycleAction,
    progress: (label: string) => Promise<unknown>,
  ): Promise<"ready" | "stopped">;
}
