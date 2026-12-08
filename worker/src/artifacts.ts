export function sharedArtifactKey(appId: string, fileName: string): string {
  return `apps/${appId}/shared/${fileName}`;
}

export function appIconArtifactKey(appId: string, fileName: string): string {
  return `apps/${appId}/icon/${fileName}`;
}

export function manifestKeyForVersion(
  appId: string,
  versionNumber: number,
): string {
  return `apps/${appId}/v${versionNumber}/manifest.json`;
}

export function contentTypeFor(fileName: string): string {
  const normalizedName = fileName.toLowerCase();
  if (normalizedName.endsWith(".json")) return "application/json";
  if (normalizedName.endsWith(".js")) return "application/javascript";
  if (normalizedName.endsWith(".css")) return "text/css";
  if (normalizedName.endsWith(".map")) return "application/json";
  if (normalizedName.endsWith(".svg")) return "image/svg+xml";
  if (normalizedName.endsWith(".png")) return "image/png";
  if (normalizedName.endsWith(".jpg") || normalizedName.endsWith(".jpeg")) return "image/jpeg";
  if (normalizedName.endsWith(".gif")) return "image/gif";
  if (normalizedName.endsWith(".webp")) return "image/webp";
  if (normalizedName.endsWith(".wasm")) return "application/wasm";
  if (normalizedName.endsWith(".sqlite")) return "application/x-sqlite3";
  if (normalizedName.endsWith(".wad")) return "application/octet-stream";
  return "application/octet-stream";
}
