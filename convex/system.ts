import { query } from "./server";

// Uses the same workspace-scoped wrapper as app data; never returns prompts,
// credentials, source files, or another workspace's jobs.
export const status = query({
  args: {},
  handler: async (ctx) => {
    const groups = await Promise.all(
      ["running", "pending"].map((status) =>
        ctx.db
          .query("jobs")
          .withIndex("by_status", (q) =>
            q.eq("status", status as "running" | "pending"),
          )
          .take(21),
      ),
    );
    return {
      jobs: groups
        .flatMap((jobs) => jobs.slice(0, 20))
        .map((job) => ({
          id: String(job._id),
          appId: job.appId,
          status: job.status,
          submittedAt: job.submittedAt,
        })),
      truncated: groups.some((jobs) => jobs.length > 20),
    };
  },
});
