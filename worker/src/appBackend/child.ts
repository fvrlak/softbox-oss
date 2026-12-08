import { pathToFileURL } from "node:url";
import { openDatabase } from "./database";
import { serveBackend } from "./server";
import type { BackendLaunch } from "./runner";

let close: (() => Promise<void>) | undefined;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await close?.();
  process.exit(0);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
process.once("disconnect", () => void stop());
process.once("message", async (config: BackendLaunch & { token: string }) => {
  let db;
  try {
    const module = await import(pathToFileURL(config.modulePath).href);
    db = openDatabase(config.binding, config);
    const server = await serveBackend(db, module.default, config.token);
    close = server.close;
    process.send?.({ type: "ready", url: server.url });
  } catch (error) {
    db?.close();
    process.send?.({
      type: "failed",
      message:
        error instanceof Error ? error.message : "Backend startup failed",
    });
    process.exitCode = 1;
    process.disconnect?.();
  }
});
