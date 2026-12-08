import { readFileSync } from "node:fs";

// Read for each request so an atomically rotated credential file takes effect
// without keeping a stale bearer in the client. Never log file contents.
export function machineToken(
  convexUrl = process.env.CONVEX_URL,
): string | undefined {
  const path = process.env.SOFTBOX_MACHINE_CREDENTIAL_FILE;
  if (!path) return process.env.SOFTBOX_MACHINE_TOKEN;
  try {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    if (
      !convexUrl ||
      saved.url !== convexUrl ||
      !saved.machineId ||
      !saved.workspaceId ||
      saved.protocolVersion !== 1 ||
      !/^sbm1\.[a-f0-9]{64}$/.test(saved.token)
    )
      throw new Error();
    return saved.token;
  } catch {
    throw new Error(
      "Machine credential file is invalid or belongs to another deployment.",
    );
  }
}
