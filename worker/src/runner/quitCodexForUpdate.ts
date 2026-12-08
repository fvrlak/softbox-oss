import { quitCodexForUpdateSchema } from "../shared/codexTerminal";
import { readUpdateJson, updatePath, type UpdateJournal } from "./updateState";

export async function quitCodexForUpdate(
  root: string,
  input: unknown,
  closeSessions: () => Promise<void>,
) {
  const { revision } = quitCodexForUpdateSchema.parse(input);
  const journal = readUpdateJson<UpdateJournal>(updatePath(root, "journal"));
  if (
    journal?.format !== 1 ||
    journal.phase !== "draining" ||
    journal.request.revision !== revision ||
    journal.request.choice === "later"
  )
    throw new Error("The update is no longer waiting for active work.");
  await closeSessions();
  return { accepted: true };
}
