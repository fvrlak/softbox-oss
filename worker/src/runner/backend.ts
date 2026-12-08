import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { chown } from "node:fs/promises";
import type { BackendLaunch, startBackend } from "../appBackend/runner";
import { databasePath } from "../appBackend/paths";
import { checkedDirectory, type RunnerConfig } from "./config";
import { docker, isolationFlags, mount } from "./docker";

export function isolatedBackend(config: RunnerConfig): typeof startBackend {
  return async (input: BackendLaunch) => {
    const directory = await checkedDirectory(
      dirname(databasePath(input.binding)),
    );
    await chown(directory, 1000, 1000);
    // The lifecycle creates private directories. After handing ownership to
    // the app, this capability-restricted coordinator cannot chmod them.
    await chown(databasePath(input.binding), 1000, 1000);
    const name = `softbox-backend-${randomBytes(12).toString("hex")}`;
    let ended!: () => void;
    const exited = new Promise<void>((resolve) => {
      ended = resolve;
    });
    const close = async () => {
      await docker(["rm", "-f", name]);
      ended();
    };
    const request: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      const response = JSON.parse(
        await docker(
          ["exec", "-i", name, "node", "/opt/softbox/backend-request.mjs"],
          {
            input: JSON.stringify({
              method: init?.method ?? "GET",
              path,
              body: init?.body,
            }),
            limit: 1_100_000,
            timeout: 15000,
          },
        ),
      );
      return new Response(response.body, {
        status: response.status,
        headers: { "Content-Type": "application/json" },
      });
    };
    try {
      await docker([
        "run",
        "-d",
        "--name",
        name,
        "--label",
        `ai.softbox.transient-root=${config.root}`,
        "--network",
        "none",
        ...isolationFlags,
        ...mount(await checkedDirectory(input.sourceRoot), "/app", true),
        ...mount(
          directory,
          join("/data/workspaces/local/apps", input.binding.appId, "live"),
        ),
        config.toolchainImage,
        "node",
        "/opt/softbox/backend.mjs",
        input.binding.appId,
      ]);
      for (let attempt = 0; ; attempt++) {
        try {
          await request("http://backend/api/health");
          break;
        } catch (error) {
          if (attempt >= 20) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      return { url: "http://backend", token: "", close, exited, request };
    } catch (error) {
      await close().catch(() => {});
      throw error;
    }
  };
}
