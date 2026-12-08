import {
  activityChunks,
  ACTIVITY_CHUNK_SIZE,
  type AgentActivity,
} from "./shared/agentActivity";

export type ActivityWrite = Omit<AgentActivity, "detail"> & {
  sequence: number;
  revision?: number;
  detailChunks: number;
  chunks: { part: number; text: string }[];
};

// Coalesce snapshots; bound telemetry memory and stored output per run.
export function createActivityRecorder(
  write: (update: ActivityWrite) => Promise<void>,
) {
  const pending = new Map<string, AgentActivity & { revision: number }>();
  const revisions = new Map<string, number>();
  const sequences = new Map<string, number>();
  const saved = new Map<string, string[]>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain = Promise.resolve();
  let failure: unknown;
  const drain = () => {
    timer = undefined;
    const batch = [...pending.values()];
    pending.clear();
    chain = chain
      .then(async () => {
        for (const item of batch) {
          const chunks = activityChunks(item.detail);
          const previous = saved.get(item.itemId) ?? [];
          const changes = chunks.flatMap((text, part) =>
            text === previous[part] ? [] : [{ part, text }],
          );
          const { detail, ...metadata } = item;
          for (
            let offset = 0;
            offset < Math.max(1, changes.length);
            offset += 8
          ) {
            const update = {
              ...metadata,
              sequence: sequences.get(item.itemId)!,
              detailChunks: chunks.length,
              chunks: changes.slice(offset, offset + 8),
            };
            // A transient telemetry write must not lose the rest of the run.
            try {
              await write(update);
            } catch {
              await write(update);
            }
          }
          if (item.status === "running") saved.set(item.itemId, chunks);
          else saved.delete(item.itemId);
        }
      })
      .catch((error) => {
        failure = error;
      });
  };
  return {
    record(item: AgentActivity) {
      if (!sequences.has(item.itemId) && sequences.size >= 512) return;
      item = {
        ...item,
        label: item.label.slice(0, 500),
        detail: item.detail.slice(0, 32 * ACTIVITY_CHUNK_SIZE),
      };
      if (!sequences.has(item.itemId))
        sequences.set(item.itemId, sequences.size);
      const revision = (revisions.get(item.itemId) ?? 0) + 1;
      revisions.set(item.itemId, revision);
      pending.set(item.itemId, { ...item, revision });
      if (!timer) timer = setTimeout(drain, 250);
    },
    async flush() {
      if (timer) clearTimeout(timer);
      drain();
      await chain;
      if (failure) throw failure;
    },
  };
}
