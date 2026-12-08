import { resolve } from "node:path";
import { createDesktopGateway } from "./hosted/desktopGateway";
import { createAppHandler } from "./hosted/createApp";
import { assertDevelopmentEnvironment } from "./localDevelopment";
import { readSystemStatus } from "./hosted/systemStatus";

assertDevelopmentEnvironment(process.env);
const server = createDesktopGateway({
  staticDir: resolve("dist-shell"),
  storagePort: 19000,
  bucket: "softbox-artifacts",
  systemStatus: readSystemStatus,
  allowedHosts: [
    "127.0.0.1:4173",
    "localhost:4173",
    "127.0.0.1:4174",
    "localhost:4174",
  ],
  createApp: createAppHandler(
    process.cwd(),
    resolve(".softbox/dev/create-app.log"),
  ),
});
server.listen(4174, "127.0.0.1", () => console.log("[dev] Local API ready."));
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
