// Fixed baseline shared by hosted admission and portable artifact publication.
export const OPERATIONAL_LIMITS = {
  pendingJobs: 32,
  concurrentJobs: 2,
  submissionsPerMinute: 20,
  submissionsPerDay: 200,
  claimsPerMinute: 60,
  progressPerMinute: 240,
  progressBytesPerMinute: 2_000_000,
  requestsPerMinute: 120,
  requestsPerDay: 20_000,
  trafficBytesPerDay: 10_000_000_000,
  requestBytes: 24_000,
  responseBytes: 4_000_000,
  artifactBytes: 4_000_000,
  artifactTotalBytes: 100_000_000,
  artifactCount: 4096,
  promptBytes: 24_000,
  historyDays: 30,
  usageDays: 35,
} as const;
export const MINUTE = 60_000;
export const DAY = 86_400_000;
export function assertArtifacts(artifacts: { body: Uint8Array }[]) {
  if (
    artifacts.length > OPERATIONAL_LIMITS.artifactCount ||
    artifacts.some(
      (a) => a.body.byteLength > OPERATIONAL_LIMITS.artifactBytes,
    ) ||
    artifacts.reduce((sum, a) => sum + a.body.byteLength, 0) >
      OPERATIONAL_LIMITS.artifactTotalBytes
  )
    throw new Error("Artifact publication exceeds size limits.");
}
