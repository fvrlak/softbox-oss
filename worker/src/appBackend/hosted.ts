import { machineToken } from "../machines/credential";
import { ConvexHttpClient } from "convex/browser";
import { BackendLifecycle, type BackendSelection } from "./lifecycle";
import { hostedDataRoot } from "./artifact";

export function createWorkspaceBackends() {
  const client = new ConvexHttpClient(process.env.CONVEX_URL!);
  return new BackendLifecycle({
    dataRoot: hostedDataRoot(),
    workspaceId: process.env.SOFTBOX_WORKSPACE_ID!,
    registry: {
      resolve: async (appId, versionId) =>
        (await client.query("apps:getBackendVersion" as any, {
          _runtimeToken: machineToken(),
          appId,
          versionId,
        })) as BackendSelection,
      activate: async (appId, versionId, expectedActiveId, mode) => {
        await client.mutation("apps:activateVersion" as any, {
          _runtimeToken: machineToken(),
          appId,
          versionId,
          expectedActiveId,
          mode,
        });
      },
    },
  });
}
