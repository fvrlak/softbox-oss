import { checkInstalledBackends } from "../src/appBackend/compatibility";
const root = process.argv[2];
if (!root?.startsWith("/"))
  throw new Error("Provide the permanent backend data root");
await checkInstalledBackends(root);
console.log(
  "Installed backend contracts and artifacts verified; no databases modified.",
);
