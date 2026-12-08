import type { Harness } from "../shared/machineProtocol";
import type { RunnerConfig } from "../runner/config";
import { CodexAdapter } from "./codex";
import { NativeAdapter } from "./native";
export function harnessAdapter(config: RunnerConfig, id: Harness) {
  return id === "codex"
    ? new CodexAdapter(config)
    : new NativeAdapter(config, id);
}
