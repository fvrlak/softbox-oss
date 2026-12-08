import { backendRoute } from "./backendRoute.js";

// No caller-selected host, query parameters, encoded separators or traversal.
export function machineRoute(path: string, method: string) {
  if (
    path.length > 1000 ||
    /[%\\?#\s]/.test(path) ||
    path.includes("..") ||
    path.includes("//")
  )
    throw new Error("Invalid machine route");
  const backend = backendRoute(path);
  const terminal = /^\/__softbox\/apps\/([a-z][a-z0-9_-]{0,63})\/(codex|opencode)-terminal$/.exec(path);
  if (terminal && method === "POST")
    return { kind: "codex-terminal" as const, harness: terminal[2] as "codex" | "opencode", appId: terminal[1] };
  if (
    backend &&
    (backend.action === "promote"
      ? method === "POST"
      : ["GET", "POST"].includes(method))
  )
    return {
      kind: "backend" as const,
      appId: backend.appId,
      versionId: backend.versionId,
    };
  const artifact =
    /^\/artifacts\/apps\/([a-z][a-z0-9_-]{0,63})\/(shared\/[A-Za-z0-9_.-]+|v[1-9][0-9]*\/manifest\.json)$/.exec(
      path,
    );
  if (artifact && ["GET", "HEAD"].includes(method))
    return {
      kind: "artifact" as const,
      appId: artifact[1],
      relative: artifact[2],
    };
  if (
    [
      "/healthz",
      "/health",
      "/__softbox/system",
      "/__softbox/apps/unwrapped",
    ].includes(path) &&
    method === "GET"
  )
    return { kind: "system" as const };
  if (
    ["/api/voice/command", "/api/features/github"].includes(path) &&
    method === "POST"
  )
    return { kind: "feature" as const };
  if (path === "/__softbox/restart-runner" && method === "POST")
    return { kind: "restart-runner" as const };
  if (path === "/__softbox/quit-codex-for-update" && method === "POST")
    return { kind: "quit-codex-for-update" as const };
  if (path === "/__softbox/install-starters" && method === "POST")
    return { kind: "starters" as const };
  if (path === "/__softbox/create-app" && method === "POST")
    return { kind: "create" as const };
  throw new Error("Unsupported machine route");
}
