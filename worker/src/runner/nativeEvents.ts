import { createServer } from "node:http";
import { chmod, chown } from "node:fs/promises";
import { join } from "node:path";
import { nativeTurnSchema, type NativeTurn } from "../shared/codexTerminal";
import { docker } from "./docker";

export async function nativeEvents(directory: string, container: string, complete: (event: NativeTurn) => Promise<void>) {
  let active = false, closing = false;
  let task: Promise<void> | undefined;
  let events = 0;
  const server = createServer(async (req, res) => {
    let admitted = false;
    try {
      if (closing || active || req.url !== "/turn" || req.method !== "POST") throw new Error("Unavailable");
      active = true;
      admitted = true;
      let body = "";
      for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 20000) throw new Error("Too large"); }
      const event = nativeTurnSchema.parse(JSON.parse(body));
      if (closing) throw new Error("Closing");
      {
        if (++events > 10000) throw new Error("Session event limit");
        task = (async () => {
          // Freeze every process in this app container while reading its source,
          // including commands Codex may have left running in the background.
          await docker(["pause", container]);
          try { await complete(event); } finally { await docker(["unpause", container]); }
        })();
        await task;
      }
      res.writeHead(200).end("{}");
    } catch { res.writeHead(409).end("{}"); }
    finally { if (admitted) active = false; }
  });
  server.requestTimeout = 45000;
  const path = join(directory, "turn.sock");
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
  await chmod(path, 0o600); await chown(path, 1000, 1000);
  return async () => {
    closing = true;
    await task?.catch(() => {});
    await new Promise<void>(resolve => server.close(() => resolve()));
  };
}
