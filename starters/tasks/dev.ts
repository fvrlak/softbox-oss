import { createServer } from "vite";
import { DatabaseSync } from "node:sqlite";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import backend from "./server/backend";
import { isInputError } from "./server/contract";
await mkdir(new URL(".data/", import.meta.url), { recursive: true });
const db = new DatabaseSync(
  new URL(".data/app.sqlite", import.meta.url).pathname,
);
db.exec(
  "PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS _local_migrations(name TEXT PRIMARY KEY, checksum TEXT NOT NULL)",
);
for (const name of (
  await readdir(new URL("migrations/", import.meta.url))
).sort()) {
  const sql = await readFile(
    new URL(`migrations/${name}`, import.meta.url),
    "utf8",
  );
  const checksum = createHash("sha256").update(sql).digest("hex");
  const old = db
    .prepare("SELECT checksum FROM _local_migrations WHERE name=?")
    .get(name);
  if (old) {
    if (old.checksum !== checksum) throw new Error("Applied migration changed");
    continue;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(sql);
    db.prepare("INSERT INTO _local_migrations VALUES (?,?)").run(
      name,
      checksum,
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
const vite = await createServer({
  server: { host: "127.0.0.1", port: 4180, strictPort: true },
  plugins: [
    {
      name: "local-sqlite",
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (!req.url?.startsWith("/api/")) return next();
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-store");
          const send = (status: number, body: unknown) => {
            res.statusCode = status;
            res.end(JSON.stringify(body));
          };
          if (
            (req.headers.origin &&
              req.headers.origin !== "http://127.0.0.1:4180") ||
            (req.headers["sec-fetch-site"] &&
              !["same-origin", "none"].includes(
                String(req.headers["sec-fetch-site"]),
              ))
          )
            return send(403, { error: "Forbidden" });
          const route = backend.operations.find(
            (op) => op.path === req.url && op.method === req.method,
          );
          if (!route) return send(404, { error: "Not found" });
          try {
            let body = "";
            if (req.method === "POST") {
              if (req.headers["content-type"] !== "application/json")
                return send(400, { error: "Expected JSON" });
              for await (const chunk of req) {
                body += chunk;
                if (Buffer.byteLength(body) > 12000)
                  return send(413, { error: "Too large" });
              }
            }
            send(
              200,
              route.handle(
                db,
                route.parse(body ? JSON.parse(body) : undefined),
              ),
            );
          } catch (e) {
            send(isInputError(e) ? 400 : 500, { error: "Request failed" });
          }
        });
      },
    },
  ],
});
await vite.listen();
vite.printUrls();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(
    signal,
    () =>
      void vite.close().then(() => {
        db.close();
        process.exit(0);
      }),
  );
