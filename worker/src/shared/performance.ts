import { z } from "zod";

const bytes = z.number().finite().nonnegative();
export const performanceSampleSchema = z.object({
  sampledAt: z.string().datetime(),
  cpuPercent: z.number().finite().nonnegative(),
  cpuCores: z.number().finite().positive(),
  memoryUsed: bytes,
  memoryTotal: bytes.positive(),
  memoryCache: bytes,
  diskUsed: bytes,
  diskTotal: bytes.positive(),
});
export const performanceResponseSchema = z.object({
  sample: performanceSampleSchema,
  jobs: z
    .array(
      z.object({
        id: z.string(),
        appId: z.string(),
        status: z.string(),
        submittedAt: z.number(),
      }),
    )
    .nullable(),
  jobsTruncated: z.boolean(),
});
export type PerformanceSample = z.infer<typeof performanceSampleSchema>;
export type PerformanceResponse = z.infer<typeof performanceResponseSchema>;
