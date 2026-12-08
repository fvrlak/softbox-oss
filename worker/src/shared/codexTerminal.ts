import { z } from "zod";
export const quitCodexForUpdateSchema = z
  .object({ revision: z.number().int().positive() })
  .strict();
export const MAX_TERMINAL_IMAGE_BYTES = 2_000_000;
export const MAX_TERMINAL_IMAGE_MESSAGE =
  Math.ceil(MAX_TERMINAL_IMAGE_BYTES / 3) * 4 + 1024;
export const terminalImageSchema = z
  .object({
    type: z.literal("image"),
    id: z.string().uuid(),
    mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
    data: z
      .string()
      .min(4)
      .max(Math.ceil(MAX_TERMINAL_IMAGE_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export type TerminalImage = z.infer<typeof terminalImageSchema>;

// Always use a paste event for multiline context, regardless of the restored
// browser emulator's modes. Embedded terminal controls must remain inert text.
export function terminalPaste(text: string) {
  return (
    "\x1b[200~" +
    text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "") +
    "\x1b[201~"
  );
}

export const terminalSizeSchema = z
  .object({
    cols: z.number().int().min(2).max(1000),
    rows: z.number().int().min(2).max(500),
  })
  .strict();
export type TerminalSize = z.infer<typeof terminalSizeSchema>;
export type TerminalEvent =
  | { type: "output"; sequence: number; data: string }
  | { type: "exit"; exitCode: number | null; signal: string | null };

export const terminalOpenSchema = z
  .object({
    connectionRevision: z.number().int().positive(),
    size: terminalSizeSchema,
  })
  .strict();
export const terminalControlSchema = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("input"), data: z.string().max(64 * 1024) })
    .strict(),
  z.object({ type: z.literal("resize"), size: terminalSizeSchema }).strict(),
  z.object({ type: z.literal("interrupt") }).strict(),
  terminalImageSchema,
]);
export type TerminalControl = z.infer<typeof terminalControlSchema>;
export type TerminalReady = {
  type: "ready";
  sessionId: string;
  sequence: number;
  snapshot: string;
  size: TerminalSize;
  renewAfterMs?: number;
  heartbeatMs?: number;
  imageUploads?: boolean;
};
export type TerminalServerEvent =
  | TerminalEvent
  | TerminalReady
  | { type: "renewed" }
  | { type: "renew-required" }
  | { type: "heartbeat" }
  | { type: "image-stored"; id: string; path: string }
  | { type: "image-error"; id: string; message: string };

export const nativeTurnSchema = z
  .object({
    session_id: z.string().uuid(),
    turn_id: z.string().min(1).max(128),
    hook_event_name: z.literal("Stop"),
    cwd: z.literal("/workspace"),
    model: z.string().min(1).max(128),
    last_assistant_message: z.string().max(4000).nullable(),
  })
  .strict();
export type NativeTurn = z.infer<typeof nativeTurnSchema>;
export const nativeSourceSchema = z
  .object({
    harness: z.enum(["codex", "opencode"]).optional(),
    captureId: z.string().uuid(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    threadId: z.string().uuid(),
    turnId: z.string().min(1).max(128),
    model: z.string().min(1).max(128),
    connectionRevision: z.number().int().positive(),
  })
  .strict();
export type NativeSource = z.infer<typeof nativeSourceSchema>;
