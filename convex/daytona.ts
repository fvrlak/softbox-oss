import { internalMutation } from "./_generated/server";
import { v } from "convex/values";

// Admin-only migration after copying existing artifacts into the Daytona MinIO.
// Keeps every version, current app state and preview/promotion status intact.
export const migrateArtifactUrls = internalMutation({
  args: { from: v.string() },
  handler: async (ctx, { from }) => {
    if (!/^https?:\/\//.test(from) || from.endsWith("/"))
      throw new Error(
        "Expected the previous artifact base URL without a trailing slash.",
      );
    let versions = 0,
      apps = 0;
    for (const version of await ctx.db.query("versions").collect()) {
      if (version.manifestUrl.startsWith(from + "/")) {
        await ctx.db.patch(version._id, {
          manifestUrl: "/artifacts" + version.manifestUrl.slice(from.length),
        });
        versions++;
      }
    }
    for (const app of await ctx.db.query("apps").collect()) {
      if (app.iconAssetPath?.startsWith(from + "/")) {
        await ctx.db.patch(app._id, {
          iconAssetPath: "/artifacts" + app.iconAssetPath.slice(from.length),
        });
        apps++;
      }
    }
    return { versions, apps };
  },
});
