import { resolve } from "node:path";
import { createServer } from "vite";
import { assertSeparateDataRoot } from "../src/appBackend/paths";
import { startBackend } from "../src/appBackend/runner";

const root = resolve(import.meta.dirname, "../..");
// Intentionally does not load any .env file or accept hosted storage configuration.
const dataRoot = resolve(root, ".softbox/sqlite-development");
assertSeparateDataRoot(dataRoot, [
  resolve(root, "apps"),
  resolve(root, "fixtures"),
  resolve(root, "releases"),
]);
const backend = await startBackend({
  binding: {
    dataRoot,
    workspaceId: "local-development",
    appId: "app_sqlitenotes01",
  },
  sourceRoot: resolve(root, "fixtures/sqlite-notes"),
  modulePath: resolve(root, "fixtures/sqlite-notes/server/backend.ts"),
  migrationsDirectory: resolve(root, "fixtures/sqlite-notes/migrations"),
  initialize: true,
});
let stop: (() => Promise<void>) | undefined;
try {
  const vite = await createServer({
    configFile: resolve(root, "fixtures/sqlite-notes/vite.config.ts"),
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
  console.log("SQLite fixture: http://127.0.0.1:4180");
} catch (error) {
  await stop?.();
  await backend.close();
  throw error;
}
