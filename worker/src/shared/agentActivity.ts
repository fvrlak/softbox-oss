export type AgentActivity = {
  itemId: string;
  kind:
    | "message"
    | "command"
    | "files"
    | "tool"
    | "search"
    | "plan"
    | "error"
    | "response";
  label: string;
  status: "running" | "completed" | "failed";
  detail: string;
};

export type AgentActivityRecord = Omit<AgentActivity, "detail"> & {
  _id: string;
  sequence: number;
  updatedAt: number;
  detailChunks: number;
};

// Leave room for UTF-8 expansion and Convex document/request overhead.
export const ACTIVITY_CHUNK_SIZE = 16_000;
export function activityChunks(text: string): string[] {
  const chunks: string[] = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + ACTIVITY_CHUNK_SIZE, text.length);
    // Keep surrogate pairs together so joining decoded chunks is lossless.
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}
