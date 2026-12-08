import { createUpdateDriver } from "./updateDriver";
import { UpdateController } from "./updateController";
import {
  durableJson,
  readUpdateJson,
  updatePath,
  type UpdateJournal,
  type UpdateRequest,
} from "./updateState";

const { driver, root, publicKey } = await createUpdateDriver(
  process.env.SOFTBOX_RUNNER_CONFIG!,
);
const journal = readUpdateJson<UpdateJournal>(updatePath(root, "journal"));
if (journal && journal.format !== 1)
  throw new Error("Unsupported controller metadata; recovery required.");
const controller = new UpdateController(driver, publicKey, journal);
await controller.recover();
const reportAlive = () =>
  durableJson(updatePath(root, "health"), { format: 1, at: Date.now() });
await reportAlive();
setInterval(() => void reportAlive().catch(() => {}), 20000);
for (;;) {
  try {
    await controller.tick(
      readUpdateJson<UpdateRequest>(updatePath(root, "request")),
    );
    await durableJson(updatePath(root, "health"), {
      format: 1,
      at: Date.now(),
    });
  } catch {
    console.error(
      "Runner update recovery is pending. Inspect the local update journal; apps remain paused.",
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 2000));
}
