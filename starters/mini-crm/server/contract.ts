import type { DatabaseSync } from "node:sqlite";

export const BACKEND_CONTRACT_VERSION = 1 as const;
export interface BackendOperation {
  method: "GET" | "POST";
  path: string;
  // Every operation must validate its input before it can touch the database.
  parse(input: unknown): unknown;
  handle(db: DatabaseSync, input: unknown): unknown;
}
export interface AppBackend {
  contractVersion: typeof BACKEND_CONTRACT_VERSION;
  operations: BackendOperation[];
}
export class InputError extends Error {
  readonly code = "INVALID_INPUT";
}

// App artifacts may bundle their own copy of this class.
export function isInputError(error: unknown): error is InputError {
  return (
    error instanceof Error && "code" in error && error.code === "INVALID_INPUT"
  );
}
