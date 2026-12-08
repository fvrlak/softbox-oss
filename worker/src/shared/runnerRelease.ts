import { z } from "zod";

// Metadata format 1 is shared by every rollback-compatible phase 7 release.
// No executable hooks, app paths or database migrations are accepted here.
export const runnerReleaseSchema = z
  .object({
    format: z.literal(1),
    version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/),
    commit: z.string().regex(/^[a-f0-9]{40}$/),
    protocol: z.literal(1),
    metadataFormat: z.literal(1),
    controllerFormat: z.literal(1),
    architecture: z.literal("linux/amd64"),
    runnerImage: z
      .string()
      .regex(/^ghcr\.io\/[a-z0-9/_-]+@sha256:[a-f0-9]{64}$/),
    toolchainImage: z
      .string()
      .regex(/^ghcr\.io\/[a-z0-9/_-]+@sha256:[a-f0-9]{64}$/),
    minimumFreeBytes: z.number().int().min(536870912).max(107374182400),
    notes: z.string().min(1).max(8000),
  })
  .strict();
export type RunnerRelease = z.infer<typeof runnerReleaseSchema>;
export const signedReleaseSchema = z
  .object({
    // Signature covers these exact UTF-8 bytes, avoiding JSON canonicalization.
    payload: z.string().max(16000),
    signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  })
  .strict();
export type SignedRelease = z.infer<typeof signedReleaseSchema>;
