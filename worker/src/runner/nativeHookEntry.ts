import { request } from "node:http";
import { nativeTurnSchema } from "../shared/codexTerminal";

// Codex invokes this synchronously. Send only the supported event fields, never
// a transcript path, authentication, arbitrary host paths, or a build command.
try {
  let raw = "";
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 128000) throw new Error("Hook input too large");
  }
  const input = JSON.parse(raw);
  const event = nativeTurnSchema.parse({
    session_id: input.session_id, turn_id: input.turn_id,
    hook_event_name: input.hook_event_name, cwd: input.cwd, model: input.model,
    last_assistant_message: typeof input.last_assistant_message === "string" ? input.last_assistant_message.slice(0, 4000) : null,
  });
  await new Promise<void>((resolve, reject) => {
    const req = request({ socketPath: "/softbox-events/turn.sock", path: "/turn", method: "POST", timeout: 45000 }, res => {
      res.resume();
      res.once("end", () => res.statusCode === 200 ? resolve() : reject(new Error("Preview unavailable")));
      res.once("error", reject);
    });
    req.once("timeout", () => req.destroy(new Error("Preview capture timed out")));
    req.once("error", reject);
    req.end(JSON.stringify(event));
  });
} catch {
  console.error("Softbox could not queue the preview. Your workspace edits are retained; check the machine connection and try again.");
  process.exitCode = 1;
}
