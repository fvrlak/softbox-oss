import { ConvexHttpClient } from "convex/browser";
import { join } from "node:path";
import type { RunnerConfig } from "../runner/config";
import { readPrivate } from "./store";
import { HarnessError } from "./types";
export class MachineValidationUnavailable extends HarnessError {
  constructor() { super("unavailable"); }
}
export async function validateHarnessMachine(config: RunnerConfig, timeoutMs = 10000) {
  // Unpaired operator acceptance can exercise the harness; it cannot claim hosted work.
  if (!config.convexUrl) return;
  try {
    const saved = JSON.parse(
      await readPrivate(join(config.root, "credentials", "machine.json")),
    );
    if (
      saved.url !== config.convexUrl ||
      saved.workspaceId !== config.workspaceId ||
      saved.protocolVersion !== 1
    )
      throw new Error();
    const client = new ConvexHttpClient(config.convexUrl, {
      logger: false,
      fetch: async (url, init) => {
        let response: Response;
        try {
          response = await fetch(url, {
            ...init,
            signal: AbortSignal.any([
              AbortSignal.timeout(timeoutMs),
              ...(init?.signal ? [init.signal] : []),
            ]),
          });
        } catch { throw new MachineValidationUnavailable(); }
        if (response.status >= 500 || response.status === 429)
          throw new MachineValidationUnavailable();
        return response;
      },
    });
    const result = await client.query("machines:reconnect" as any, {
      token: saved.token,
      protocolVersion: 1,
    });
    if (
      result.machineId !== saved.machineId ||
      result.workspaceId !== config.workspaceId
    )
      throw new Error();
  } catch (error) {
    if (error instanceof MachineValidationUnavailable) throw error;
    throw new HarnessError("authentication");
  }
}
