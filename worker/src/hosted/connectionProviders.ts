import { Daytona } from "@daytona/sdk";

// Only messages constructed here may be returned to the browser. SDK errors can
// contain request headers and must never be exposed or logged verbatim.
export class ConnectionValidationError extends Error {}

export function validateKeyInput(value: unknown): string {
  const key = typeof value === "string" ? value.trim() : "";
  if (key.length < 10 || key.length > 4096 || /\s/.test(key))
    throw new ConnectionValidationError("Enter a valid provider API key.");
  return key;
}
export async function validateDaytonaKey(key: string, sandboxId?: string) {
  try {
    const client = new Daytona({ apiKey: key });
    if (sandboxId) {
      const sandbox = await client.get(sandboxId);
      if (sandbox.id !== sandboxId) throw new Error();
    } else {
      // An empty organization is valid; this call only verifies read access.
      await client.list({ limit: 1 }).next();
    }
  } catch {
    throw new ConnectionValidationError(
      sandboxId
        ? "This Daytona key cannot access your assigned sandbox. Use a key from the Daytona organization that owns it, with sandbox read and lifecycle permissions."
        : "Daytona rejected this key. Use a key with sandbox and snapshot permissions to set up your machine.",
    );
  }
}
