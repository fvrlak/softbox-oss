import { createServer, type IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  BACKEND_CONTRACT_VERSION,
  InputError,
  isInputError,
  type AppBackend,
} from "./contract";
import { databaseError } from "./database";

async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw new InputError("Request body too large");
    chunks.push(Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new InputError("Expected JSON");
  }
}

export async function serveBackend(
  db: DatabaseSync,
  backend: AppBackend,
  token: string,
) {
  if (backend.contractVersion !== BACKEND_CONTRACT_VERSION)
    throw new Error("Unsupported backend contract");
  const routes = new Map(
    backend.operations.map((op) => [`${op.method} ${op.path}`, op]),
  );
  if (
    routes.size !== backend.operations.length ||
    backend.operations.some((op) => !/^\/api\/[a-z0-9/-]+$/.test(op.path))
  )
    throw new Error("Invalid backend routes");
  let closing = false;
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const send = (status: number, body: unknown) => {
      res.writeHead(status);
      res.end(JSON.stringify(body));
    };
    // Only the local proxy has the process capability. Never expose it to browser code.
    if (req.headers.authorization !== `Bearer ${token}`)
      return send(403, { error: "FORBIDDEN" });
    if (closing) return send(503, { error: "BACKEND_STOPPING" });
    const route = routes.get(`${req.method} ${req.url}`); // Query strings/path selectors are not part of contract 1.
    if (!route) return send(404, { error: "NOT_FOUND" });
    const timer = setTimeout(() => req.destroy(), 5000);
    try {
      if (
        req.method === "POST" &&
        req.headers["content-type"]?.split(";")[0] !== "application/json"
      )
        throw new InputError("Expected application/json");
      const input = route.parse(
        req.method === "POST" ? await readBody(req) : undefined,
      );
      const result = route.handle(db, input);
      if (result instanceof Promise)
        throw new Error("Contract 1 handlers must be synchronous");
      send(200, result);
    } catch (error) {
      if (isInputError(error))
        send(400, { error: "INVALID_INPUT", message: error.message });
      else {
        const failure = databaseError(error);
        send(failure.code === "DATABASE_BUSY" ? 503 : 500, {
          error: failure.code,
        });
      }
    } finally {
      clearTimeout(timer);
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.maxRequestsPerSocket = 100;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing backend address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        closing = true;
        server.close((error) => {
          db.close();
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections();
      }),
  };
}
