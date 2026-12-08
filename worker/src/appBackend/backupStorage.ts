import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { RecoveryError, type BackupStore } from "./recovery";

// Dedicated credentials and bucket: never reuse the public frontend artifact store.
export function loadBackupStorage(env: NodeJS.ProcessEnv = process.env) {
  const required = [
    "SOFTBOX_BACKUP_ENDPOINT",
    "SOFTBOX_BACKUP_BUCKET",
    "SOFTBOX_BACKUP_ACCESS_KEY_ID",
    "SOFTBOX_BACKUP_SECRET_ACCESS_KEY",
    "SOFTBOX_BACKUP_ENCRYPTION_KEY",
    "SOFTBOX_BACKUP_RETENTION_DAYS",
  ] as const;
  for (const name of required)
    if (!env[name])
      throw new RecoveryError(`Missing backup configuration: ${name}`);
  const endpoint = new URL(env.SOFTBOX_BACKUP_ENDPOINT!);
  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !["", "/"].includes(endpoint.pathname) ||
    /^(localhost|127\.|\[|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
      endpoint.hostname,
    )
  )
    throw new RecoveryError("Backups require an external HTTPS S3/R2 endpoint");
  if (env.SOFTBOX_BACKUP_PRIVATE_OFF_MACHINE !== "true")
    throw new RecoveryError(
      "Confirm a private bucket outside the workspace with SOFTBOX_BACKUP_PRIVATE_OFF_MACHINE=true",
    );
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(env.SOFTBOX_BACKUP_BUCKET!))
    throw new RecoveryError("Invalid backup bucket");
  if (!/^[a-f0-9]{64}$/i.test(env.SOFTBOX_BACKUP_ENCRYPTION_KEY!))
    throw new RecoveryError("Invalid backup encryption key");
  const retentionDays = Number(env.SOFTBOX_BACKUP_RETENTION_DAYS);
  if (!Number.isInteger(retentionDays) || retentionDays < 1)
    throw new RecoveryError("Invalid backup retention days");
  return {
    endpoint: endpoint.origin,
    bucket: env.SOFTBOX_BACKUP_BUCKET!,
    region: env.SOFTBOX_BACKUP_REGION ?? "auto",
    accessKeyId: env.SOFTBOX_BACKUP_ACCESS_KEY_ID!,
    secretAccessKey: env.SOFTBOX_BACKUP_SECRET_ACCESS_KEY!,
    encryptionKey: env.SOFTBOX_BACKUP_ENCRYPTION_KEY!,
    retentionDays,
  };
}
export function createBackupStore(
  config: ReturnType<typeof loadBackupStorage>,
): BackupStore {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    maxAttempts: 3,
  });
  const sendOptions = () => ({ abortSignal: AbortSignal.timeout(120_000) });
  return {
    async put(key, bytes) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: bytes,
          ContentType: "application/octet-stream",
          IfNoneMatch: "*",
        }),
        sendOptions(),
      );
    },
    async get(key) {
      const result = await client.send(
        new GetObjectCommand({ Bucket: config.bucket, Key: key }),
        sendOptions(),
      );
      if (!result.Body) throw new RecoveryError("Backup object has no content");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > 128 * 1024 * 1024)
          throw new RecoveryError("Backup exceeds archive size limit");
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    },
    async list(prefix) {
      const objects: { key: string; modified: Date }[] = [];
      let token: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({
            Bucket: config.bucket,
            Prefix: prefix,
            ContinuationToken: token,
          }),
          sendOptions(),
        );
        for (const object of page.Contents ?? [])
          if (object.Key && object.LastModified)
            objects.push({ key: object.Key, modified: object.LastModified });
        if (page.IsTruncated && !page.NextContinuationToken)
          throw new RecoveryError(
            "Incomplete backup listing; retention aborted",
          );
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return objects;
    },
    async delete(key) {
      await client.send(
        new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
        sendOptions(),
      );
    },
  };
}
