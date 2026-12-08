export type ServiceStatus = "running" | "unavailable" | "unknown";

export type SystemStatus = {
  sampledAt: string;
  environment: string;
  location: "Local" | "Daytona";
  machine: {
    hostname: string;
    platform: string;
    release: string;
    architecture: string;
    cpuModel: string;
    cpuCores: number;
    loadAverage: number[];
    memoryTotal: number;
    memoryFree: number;
    memoryLimit: number | null;
    disk: { total: number; available: number } | null;
    uptime: number;
  };
  runtime: {
    node: string;
    uptime: number;
    memory: number;
    commit: string | null;
    sandboxId: string | null;
  };
  services: {
    api: ServiceStatus;
    worker: ServiceStatus;
    redis: ServiceStatus;
    storage: ServiceStatus;
    convex: ServiceStatus;
  };
  queue: {
    active: number;
    waiting: number;
    delayed: number;
    failed: number;
  } | null;
  jobs: Array<{
    id: string;
    appId: string;
    status: string;
    submittedAt: number;
  }> | null;
  jobsTruncated: boolean;
};
