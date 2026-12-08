import { z } from "zod";

export const voiceRequestSchema = z
  .object({
    transcript: z.string().trim().min(1).max(1000),
    shellId: z.string().min(1).max(128),
    focusedAppId: z.string().max(128).nullable(),
  })
  .strict();

export const voiceActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["open_app", "close_app", "edit_app"]),
    appId: z.string().min(1),
  }),
  z.object({ action: z.enum(["restart", "shutdown"]), appId: z.null() }),
]);
export type VoiceAction = z.infer<typeof voiceActionSchema>;
export const voiceResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("action"), command: voiceActionSchema }),
  z.object({ kind: z.literal("clarify"), message: z.string() }),
]);
export type VoiceResult = z.infer<typeof voiceResultSchema>;
export type VoiceApp = { appId: string; name: string; slug?: string | null };
