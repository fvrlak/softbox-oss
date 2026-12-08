import { publicIpv4 } from "./transport.js";

export class VpsInputError extends Error {}
export type VpsLogin = {
  host: string;
  port: number;
  username: string;
  auth: "key" | "password";
  secret: string;
  passphrase?: string;
};
export function vpsLogin(input: any): VpsLogin {
  const host = typeof input?.host === "string" ? input.host.trim() : "";
  const username =
    typeof input?.username === "string" ? input.username.trim() : "";
  const port = input?.port ?? 22;
  if (!publicIpv4(host))
    throw new VpsInputError("Enter your server's public IPv4 address.");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new VpsInputError("Enter a valid SSH port.");
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(username))
    throw new VpsInputError("Enter a valid SSH username.");
  if (
    !["key", "password"].includes(input.auth) ||
    typeof input.secret !== "string" ||
    !input.secret ||
    input.secret.length > 16000 ||
    input.secret.includes("\0")
  )
    throw new VpsInputError("Enter your SSH private key or password.");
  if (input.auth === "password" && /[\r\n]/.test(input.secret))
    throw new VpsInputError("SSH passwords must be a single line.");
  if (
    input.passphrase !== undefined &&
    (typeof input.passphrase !== "string" || input.passphrase.length > 1024)
  )
    throw new VpsInputError("Invalid private key passphrase.");
  return {
    host,
    username,
    port,
    auth: input.auth,
    secret: input.secret,
    ...(input.auth === "key" && input.passphrase
      ? { passphrase: input.passphrase }
      : {}),
  };
}

export const vpsEndpoint = (host: string) => {
  if (!publicIpv4(host))
    throw new VpsInputError("Expected a public IPv4 address.");
  return `https://${host.replaceAll(".", "-")}.sslip.io`;
};
