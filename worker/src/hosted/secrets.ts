import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type SecretContext = {
  environment: string;
  ownerId: string;
  provider: string;
};
function key(value: string) {
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32)
    throw new Error("Configure a 32-byte connection encryption key.");
  return bytes;
}
function aad(context: SecretContext) {
  return Buffer.from(
    JSON.stringify([
      "softbox-connections-v1",
      context.environment,
      context.ownerId,
      context.provider,
    ]),
  );
}
export function encryptSecret(
  secret: string,
  encryptionKey: string,
  context: SecretContext,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(encryptionKey), iv);
  cipher.setAAD(aad(context));
  const encrypted = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}
export function decryptSecret(
  envelope: string,
  encryptionKey: string,
  context: SecretContext,
): string {
  try {
    const [version, iv, tag, data, extra] = envelope.split(".");
    if (version !== "v1" || !iv || !tag || !data || extra) throw new Error();
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(encryptionKey),
      Buffer.from(iv, "base64url"),
    );
    decipher.setAAD(aad(context));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("The saved connection cannot be decrypted.");
  }
}
