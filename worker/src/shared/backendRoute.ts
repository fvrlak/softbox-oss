// Exact allowlist shared by the authenticated edge and private workspace gateway.
export function removeMachineRewriteParameter(url: URL): void {
  // Vercel's /__softbox/:path* rewrite passes its capture to the function
  // as a query parameter. It is routing metadata, never an app input.
  if (
    !backendRoute(url.pathname) &&
    url.pathname !== "/__softbox/quit-codex-for-update"
  ) return;
  const captures = url.searchParams.getAll("path");
  if (
    captures.length === 1 &&
    captures[0] === url.pathname.slice("/__softbox/".length)
  )
    url.searchParams.delete("path");
}

export function backendRoute(path: string) {
  const match =
    /^\/__softbox\/app-backend\/(app_[a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]{1,128})\/(promote|(?:live|preview)\/api\/[a-z0-9/-]+)$/.exec(
      path,
    );
  if (!match) return null;
  const [, appId, versionId, action] = match;
  return {
    appId,
    versionId,
    action,
    mode: action.startsWith("preview/")
      ? ("preview" as const)
      : ("live" as const),
    path: action.slice(action.indexOf("/")),
  };
}
