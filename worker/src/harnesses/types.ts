import type { Harness } from "../shared/machineProtocol";
export type HarnessStatus = {
  harness: Harness;
  revision: number;
  authenticated: boolean;
  method: "apiKey" | "chatgpt" | null;
  models: string[];
};
export type HarnessSession = {
  appId: string;
  harness: Harness;
  connectionRevision: number;
  model: string;
  id: string;
};
export type HarnessResult = {
  session: HarnessSession;
  text: string;
  resumed: boolean;
};
export class HarnessError extends Error {
  constructor(
    readonly code:
      | "unavailable"
      | "authentication"
      | "model"
      | "session"
      | "cancelled"
      | "busy"
      | "failed",
  ) {
    super(
      {
        unavailable: "The selected harness is unavailable.",
        authentication: "Reconnect the machine-local harness connection.",
        model: "The selected model is unavailable for this connection.",
        session: "This session belongs to another app or credential context.",
        cancelled: "Harness execution was cancelled.",
        busy: "Another harness operation is running.",
        failed:
          "The harness failed. Check account access, usage limits and connectivity.",
      }[code],
    );
    this.name = "HarnessError";
  }
}
export interface HarnessAdapter {
  readonly id: Harness;
  status(): Promise<HarnessStatus>;
  run(input: {
    appId: string;
    model: string;
    connectionRevision: number;
    prompt: string;
    session?: HarnessSession;
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
  }): Promise<HarnessResult>;
  disconnect(): Promise<void>;
}
