import { DaytonaNotFoundError, type Daytona } from "@daytona/sdk";

export async function deleteResetResource(
  client: Daytona,
  target: { reference: string; setupName?: string } | null,
  snapshot: string | null,
  verifySandbox: (sandboxId: string) => Promise<void>,
) {
  if (target) {
    let sandbox;
    try {
      sandbox = await client.get(target.reference);
    } catch (error) {
      if (error instanceof DaytonaNotFoundError) return;
      throw error;
    }
    if (target.setupName) {
      if (sandbox.labels?.["softbox-setup"] !== target.setupName)
        throw new Error("Sandbox setup ownership mismatch.");
    } else if (sandbox.id !== target.reference)
      throw new Error("Sandbox identity mismatch.");
    await verifySandbox(sandbox.id);
    if (sandbox.state === "started") await sandbox.stop(90);
    await client.delete(sandbox, 90, true);
    try {
      await client.get(target.reference);
    } catch (error) {
      if (error instanceof DaytonaNotFoundError) return;
      throw error;
    }
    throw new Error("Sandbox deletion has not finished.");
  }
  if (!snapshot || !/^softbox-[a-zA-Z0-9]+$/.test(snapshot))
    throw new Error("Invalid reset snapshot.");
  try {
    await client.snapshot.get(snapshot);
  } catch (error) {
    if (error instanceof DaytonaNotFoundError) return;
    throw error;
  }
  await client.snapshot.delete(snapshot);
  try {
    await client.snapshot.get(snapshot);
  } catch (error) {
    if (error instanceof DaytonaNotFoundError) return;
    throw error;
  }
  throw new Error("Snapshot deletion has not finished.");
}
