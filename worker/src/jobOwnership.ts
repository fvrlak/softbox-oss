export function queueJobId(jobId: string): string {
  return `job-${jobId.replace(/:/g, "-")}`;
}

// A slow agent is still owned work. Queue errors propagate so an unavailable
// Redis never becomes evidence that a job was abandoned.
export async function isJobInFlight(
  jobId: string,
  activeJobIds: ReadonlySet<string>,
  queue: {
    getJob(id: string): Promise<{ getState(): Promise<string> } | undefined>;
  },
): Promise<boolean> {
  if (activeJobIds.has(jobId)) return true;
  const queued = await queue.getJob(queueJobId(jobId));
  if (!queued) return false;
  const state = await queued.getState();
  return state !== "completed" && state !== "failed" && state !== "unknown";
}
