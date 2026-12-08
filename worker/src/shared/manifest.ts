import { z } from "zod";

// Relative artifact URLs keep a private Daytona desktop portable between signed URLs.
const artifactUrl = z.union([
  z.string().url(),
  z
    .string()
    .regex(/^\/artifacts\/[A-Za-z0-9_./-]+$/)
    .refine((path) => !path.split("/").includes("..")),
]);

export const liveManifestSchema = z.object({
  iconUrl: artifactUrl.optional(),
  assets: z.array(z.object({ url: artifactUrl, contentType: z.string().max(100) })).max(4096).optional(),
  backend: z.object({ contractVersion: z.literal(1), digest: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  version: z.number().int().positive(),
  entryUrl: artifactUrl,
  cssUrls: z.array(artifactUrl).optional().default([]),
  chunkBaseUrl: artifactUrl,
  createdAt: z.number().int().positive(),
  appId: z.string(),
  stateSchemaVersion: z.number().int().positive(),
  stateJson: z.string(),
});

export type LiveManifest = z.infer<typeof liveManifestSchema>;
