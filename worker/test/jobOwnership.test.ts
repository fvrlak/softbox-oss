import { expect, it, vi } from "vitest";
import { isJobInFlight } from "../src/jobOwnership";
import { reclaimStaleRunningJobs } from "../src/jobs";
import type { WorkerConfig } from "../src/config";
import type { ConvexRuntimeClient } from "../src/convex";

it("keeps locally executing jobs even if their queue entry disappears", async () => {
  const queue = {
    getJob: vi.fn().mockRejectedValue(new Error("Redis unavailable")),
  };
  expect(await isJobInFlight("long", new Set(["long"]), queue)).toBe(true);
  expect(queue.getJob).not.toHaveBeenCalled();
});
it.each(["active", "waiting", "delayed", "prioritized", "waiting-children"])(
  "keeps jobs owned by another worker or awaiting processing (%s)",
  async (state) => {
    const queue = {
      getJob: vi.fn().mockResolvedValue({ getState: async () => state }),
    };
    expect(await isJobInFlight("job:1", new Set(), queue)).toBe(true);
    expect(queue.getJob).toHaveBeenCalledWith("job-job-1");
  },
);
it("reclaims only old jobs with no live or queued work and leaves recent jobs to the age query", async () => {
  const failed = vi.fn();
  const list = vi.fn().mockResolvedValue([
    { _id: "long", appId: "app" },
    { _id: "orphan", appId: "app" },
    { _id: "failed", appId: "app" },
  ]);
  const queue = {
    getJob: vi.fn(async (id: string) =>
      id === "job-failed" ? { getState: async () => "failed" } : undefined,
    ),
  };
  await reclaimStaleRunningJobs(
    { staleJobTimeoutMs: 360000 } as WorkerConfig,
    {
      listStaleRunningJobs: list,
      recordBuildFailure: failed,
    } as unknown as ConvexRuntimeClient,
    (id) => isJobInFlight(id, new Set(["long"]), queue),
  );
  expect(failed.mock.calls.map(([args]) => args.jobId)).toEqual([
    "orphan",
    "failed",
  ]);
  expect(list.mock.calls[0][0]).toBeLessThanOrEqual(Date.now() - 360000);
});
it("does not reclaim work when queue ownership cannot be checked", async () => {
  const failed = vi.fn();
  const queue = {
    getJob: vi.fn().mockRejectedValue(new Error("Redis unavailable")),
  };
  await expect(
    reclaimStaleRunningJobs(
      { staleJobTimeoutMs: 360000 } as WorkerConfig,
      {
        listStaleRunningJobs: async () => [{ _id: "long", appId: "app" }],
        recordBuildFailure: failed,
      } as unknown as ConvexRuntimeClient,
      (id) => isJobInFlight(id, new Set(), queue),
    ),
  ).rejects.toThrow("Redis unavailable");
  expect(failed).not.toHaveBeenCalled();
});
