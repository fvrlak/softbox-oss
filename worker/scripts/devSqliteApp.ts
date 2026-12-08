import { resolve } from "node:path";
import { createServer } from "vite";
import { startBackend } from "../src/appBackend/runner";

import { getWrappedApp } from "../src/templates";
import { localBinding } from "../src/sqliteStarter";
import { readFile } from "node:fs/promises";
const root = resolve(import.meta.dirname, "../..");
const arg = process.argv.indexOf("--app-root");
if (arg < 0 || !process.argv[arg + 1])
  throw new Error("Supply --app-root apps/<slug>");
const appRoot = resolve(root, process.argv[arg + 1]);
const config = JSON.parse(
  await readFile(resolve(appRoot, "softbox.config.json"), "utf8"),
);
const app = getWrappedApp(root, config.appId);
if (app.root !== appRoot || !app.backend)
  throw new Error("Expected a registered SQLite app");
const backend = await startBackend({
  binding: localBinding(root, app.appId),
  sourceRoot: app.root,
  modulePath: resolve(app.root, app.backend.entry),
  migrationsDirectory: resolve(app.root, app.backend.migrations),
  initialize: true,
});
let stop: (() => Promise<void>) | undefined;
try {
  const vite = await createServer({
    configFile: resolve(app.root, "vite.config.ts"),
    envFile: false,
    server: {
      port: 4180,
      strictPort: true,
      host: "127.0.0.1",
      proxy: {
        "/api": {
          target: backend.url,
          headers: { authorization: `Bearer ${backend.token}` },
          configure(proxy) {
            proxy.on("proxyReq", (proxyReq, req) => {
              // The fixture has no login; same-origin JSON requests only, behind loopback Vite.
              if (
                (req.headers.origin &&
                  req.headers.origin !== "http://127.0.0.1:4180") ||
                (req.headers["sec-fetch-site"] &&
                  !["same-origin", "none"].includes(
                    String(req.headers["sec-fetch-site"]),
                  ))
              )
                proxyReq.destroy();
            });
          },
        },
      },
    },
  });
  let stopping = false;
  stop = async () => {
    if (stopping) return;
    stopping = true;
    await vite.close();
    await backend.close();
  };
  process.once("SIGINT", () => void stop?.());
  process.once("SIGTERM", () => void stop?.());
  void backend.exited.then(() => stop?.());
  await vite.listen();
  console.log("SQLite app: http://127.0.0.1:4180");
} catch (error) {
  await stop?.();
  await backend.close();
  throw error;
}
