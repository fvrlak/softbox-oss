import {
  CompactEncrypt,
  importJWK,
  calculateJwkThumbprint,
  type JWK,
} from "jose";
export async function keyFingerprint(key: JWK) {
  const thumb = await calculateJwkThumbprint(key, "sha256");
  // Pairing protocol uses a 64-character hex SHA-256 verifier.
  const bytes = Uint8Array.from(
    atob(thumb.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function sealCredential(key: JWK, payload: unknown) {
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({
      alg: "RSA-OAEP-256",
      enc: "A256GCM",
      typ: "softbox-credential+json",
    })
    .encrypt(await importJWK(key, "RSA-OAEP-256"));
}
