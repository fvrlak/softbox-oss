import { createHash } from "node:crypto";
import { request } from "node:http";
import { nativeTurnSchema } from "../shared/codexTerminal";

// OpenCode's supported plugin API emits session.idle for a finished turn.
// Only the completed source is captured; conversation and credentials stay local.
export const SoftboxPreview = async ({ client }: { client: any }) => {
  let queue = Promise.resolve();
  const completed = new Set<string>();
  return {
    "experimental.chat.system.transform": async (_: unknown, output: { system: string[] }) => {
      if (process.env.SOFTBOX_APP_READ_INSTRUCTIONS)
        output.system.push(process.env.SOFTBOX_APP_READ_INSTRUCTIONS);
    },
    event: async ({ event }: { event: { type: string; properties: { sessionID?: string } } }) => {
      if (event.type !== "session.idle" || !event.properties.sessionID) return;
      const sessionID = event.properties.sessionID;
      queue = queue.then(async () => {
        const session = await client.session.get({ path: { id: sessionID } });
        if (!session.data || session.data.parentID) return; // Subagents share the parent workspace.
        const messages = await client.session.messages({ path: { id: sessionID } });
        const info = messages.data?.findLast((m: any) => m.info.role === "assistant")?.info;
        if (!info || info.error || !info.time?.completed || info.finish !== "stop" || completed.has(info.id)) return;
        // Stable UUID for the native capture protocol, preserving OpenCode's own IDs in its private database.
        const hex = createHash("sha256").update(sessionID).digest("hex");
        const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
        const turn = nativeTurnSchema.parse({ session_id: id, turn_id: info.id,
          hook_event_name: "Stop", cwd: "/workspace", model: `${info.providerID}/${info.modelID}`,
          last_assistant_message: null });
        await new Promise<void>((resolve, reject) => {
          const req = request({ socketPath: process.env.SOFTBOX_NATIVE_EVENTS_SOCKET ?? "/softbox-events/turn.sock", path: "/turn", method: "POST", timeout: 45000 }, res => {
            res.resume();
            res.once("end", () => res.statusCode === 200 ? resolve() : reject(new Error("Preview capture unavailable")));
            res.once("error", reject);
          });
          req.once("timeout", () => req.destroy(new Error("Preview capture timed out")));
          req.once("error", reject);
          req.end(JSON.stringify(turn));
        });
        completed.add(info.id);
        if (completed.size > 10000) completed.delete(completed.values().next().value!);
      }).catch(async () => {
        await client.tui.showToast({ body: { title: "Softbox preview", message: "Could not queue the preview. Your edits are retained; check the machine connection and try again.", variant: "error" } }).catch(() => {});
      });
      await queue;
    },
  };
};
