import { OPERATIONAL_LIMITS } from "../shared/operationalLimits.js";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const digest = (body: string | Uint8Array) =>
  createHash("sha256").update(body).digest("hex");
export function responseProof(
  proof: string,
  status: number,
  contentType: string,
  body: Uint8Array,
) {
  return createHmac("sha256", proof)
    .update(`${status}\n${contentType}\n${digest(body)}`)
    .digest("hex");
}
export function verifyResponse(proof: string, response: MachineResponse) {
  const expected = responseProof(
    proof,
    response.status,
    response.contentType,
    response.body,
  );
  if (
    !response.proof ||
    response.proof.length !== expected.length ||
    !timingSafeEqual(Buffer.from(response.proof), Buffer.from(expected))
  )
    throw new Error("Machine endpoint identity verification failed");
}
// Initial transport deliberately accepts public IPv4 only. Reject every address
// in a mixed DNS answer, then pin the checked address at connection time.
export function publicIpv4(address: string) {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split(".").map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}
export type MachineResponse = {
  status: number;
  contentType: string;
  body: Buffer;
  proof?: string;
};
export async function publicHttps(
  url: URL,
  headers: Record<string, string>,
  method: string,
  body?: string,
): Promise<MachineResponse> {
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    url.hash
  )
    throw new Error("Expected public HTTPS on port 443");
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some((a) => !publicIpv4(a.address)))
    throw new Error(
      "Machine endpoint must resolve exclusively to public IPv4 addresses",
    );
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        headers,
        lookup: (_host, options, cb) =>
          options.all
            ? (cb as any)(null, [{ address: addresses[0].address, family: 4 }])
            : cb(null, addresses[0].address, 4),
      },
      (res) => {
        if ((res.statusCode ?? 500) >= 300 && (res.statusCode ?? 500) < 400) {
          res.destroy();
          reject(new Error("Machine redirects are forbidden"));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > OPERATIONAL_LIMITS.responseBytes)
            res.destroy(new Error("Machine response exceeds limit"));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 502,
            contentType: String(
              res.headers["content-type"] ?? "application/octet-stream",
            ),
            proof: res.headers["x-softbox-proof"] as string | undefined,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    const timer = setTimeout(
      () => req.destroy(new Error("Machine is offline or request timed out")),
      25_000,
    );
    req.once("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end(body);
  });
}
