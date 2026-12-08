import { createServer } from "node:http";
import { resolve4 } from "node:dns/promises";
import { connect } from "node:net";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";

// IPv4-only dialing deliberately avoids mapped IPv6 and transition mechanisms.
export function publicIPv4(address: string): boolean {
  const p = address.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return false;
  const [a, b] = p;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && [0, 168].includes(b)) ||
    (a === 192 && b === 88 && p[2] === 99) ||
    (a === 198 && [18, 19, 51].includes(b)) ||
    (a === 203 && b === 0 && p[2] === 113)
  );
}
export function authorized(value: string | undefined, expected: string) {
  const actual = Buffer.from(value ?? "");
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}
export function createEgressProxy(token: string, hosts: string[], options: {
  dial?: typeof connect;
  idleTimeoutMs?: number;
} = {}) {
  const server = createServer((_req, res) => {
    res.writeHead(405);
    res.end();
  });
  server.maxConnections = 32;
  server.headersTimeout = 10_000;
  server.on("connect", async (req, downstream, head) => {
    // The peer can reset the tunnel while DNS is pending, before an upstream
    // exists. Install the listener before the first await or denial response.
    downstream.on("error", () => downstream.destroy());
    const deny = (code: number) =>
      !downstream.destroyed &&
      downstream.end(`HTTP/1.1 ${code} Denied\r\nConnection: close\r\n\r\n`);
    if (
      !authorized(
        req.headers["proxy-authorization"],
        `Basic ${Buffer.from(`job:${token}`).toString("base64")}`,
      )
    ) {
      deny(407);
      return;
    }
    const match = /^([a-z0-9.-]+):443$/.exec(req.url ?? "");
    if (!match || !hosts.includes(match[1]) || head.length) {
      deny(403);
      return;
    }
    try {
      const addresses = await resolve4(match[1]);
      if (downstream.destroyed) return;
      if (!addresses.length || addresses.some((a) => !publicIPv4(a))) {
        deny(403);
        return;
      }
      const upstream = (options.dial ?? connect)({ host: addresses[0], port: 443 });
      const disconnect = () => {
        downstream.destroy();
        upstream.destroy();
      };
      const connecting = setTimeout(disconnect, 10_000);
      let bytes = 0;
      const account = (data: Buffer) => {
        bytes += data.length;
        if (bytes > 128 * 1024 * 1024) {
          downstream.destroy();
          upstream.destroy();
        }
      };
      downstream.on("data", account);
      upstream.on("data", account);
      downstream.on("error", () => upstream.destroy());
      upstream.on("error", () => downstream.destroy());
      downstream.on("close", () => {
        clearTimeout(connecting);
        upstream.destroy();
      });
      upstream.on("close", () => {
        clearTimeout(connecting);
        downstream.destroy();
      });
      upstream.once("connect", () => {
        clearTimeout(connecting);
        // Socket inactivity resets on reads/writes. An active model response
        // must not be cut off merely because its tunnel is two minutes old.
        upstream.setTimeout(options.idleTimeoutMs ?? 300_000, disconnect);
        downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        downstream.pipe(upstream).pipe(downstream);
      });
    } catch {
      deny(403);
    }
  });
  return server;
}
export async function startEgressProxy() {
  const config = JSON.parse(await readFile("/proxy/config.json", "utf8"));
  createEgressProxy(config.token, config.hosts).listen(3128, "0.0.0.0");
}
