import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { openDatabase } from "../appBackend/database";
import { serveBackend } from "../appBackend/server";

const appId = process.argv[2];
const modulePath = "/app/backend.mjs";
const module = await import(modulePath);
const db = openDatabase(
  { dataRoot: "/data", workspaceId: "local", appId },
  {
    migrationsDirectory: "/app/migrations",
    validateOnly: true,
  },
);
const token = randomBytes(32).toString("hex");
const server = await serveBackend(db, module.default, token);
await writeFile(
  "/tmp/backend.json",
  JSON.stringify({ url: server.url, token }),
  { mode: 0o600 },
);
process.once("SIGTERM", () => void server.close().then(() => process.exit(0)));
