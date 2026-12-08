// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { createConnection, createServer, type Socket } from "node:net";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

const dns = vi.hoisted(() => ({ resolve4: vi.fn() }));
vi.mock("node:dns/promises", () => dns);
import { createEgressProxy } from "../../src/runner/egress";

const servers: ReturnType<typeof createEgressProxy>[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  vi.clearAllMocks();
});

it("survives a downstream reset during DNS and continues denying unauthorized tunnels", async () => {
  let finishDns!: (addresses: string[]) => void;
  dns.resolve4.mockImplementation(() => new Promise<string[]>(resolve => { finishDns = resolve; }));
  const server = createEgressProxy("fixture-token", ["api.anthropic.com"]);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const connected = once(server, "connect");
  const peer = createConnection(port, "127.0.0.1");
  sockets.push(peer);
  peer.on("error", () => {});
  await once(peer, "connect");
  const auth = Buffer.from("job:fixture-token").toString("base64");
  peer.write(`CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: api.anthropic.com:443\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`);
  const [, downstream] = await connected;
  sockets.push(downstream);
  expect(dns.resolve4).toHaveBeenCalledOnce();
  // This was the real VPS failure: the socket emitted ECONNRESET before DNS
  // completed, when the old listener had not yet been installed.
  expect(() => downstream.emit("error", Object.assign(new Error("read reset"), { code: "ECONNRESET" }))).not.toThrow();
  expect(downstream.destroyed).toBe(true);
  finishDns(["104.16.24.34"]);
  await new Promise(resolve => setImmediate(resolve));

  const denied = createConnection(port, "127.0.0.1");
  sockets.push(denied);
  await once(denied, "connect");
  const response = once(denied, "data");
  denied.write("CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: api.anthropic.com:443\r\n\r\n");
  expect(String((await response)[0])).toContain("407 Denied");
  expect(dns.resolve4).toHaveBeenCalledOnce();
});
it("keeps a continuously active tunnel open beyond its idle interval, then closes a truly idle tunnel", async () => {
  dns.resolve4.mockResolvedValue(["104.16.24.34"]);
  const echo = createServer(socket => { sockets.push(socket); socket.pipe(socket); });
  echo.listen(0,"127.0.0.1"); await once(echo,"listening");
  const upstreamPort=(echo.address() as AddressInfo).port;
  const proxy=createEgressProxy("fixture-token",["api.openai.com"],{
    dial: (() => createConnection(upstreamPort,"127.0.0.1")) as typeof createConnection,
    idleTimeoutMs: 150,
  });
  servers.push(proxy); proxy.listen(0,"127.0.0.1"); await once(proxy,"listening");
  const peer=createConnection((proxy.address() as AddressInfo).port,"127.0.0.1"); sockets.push(peer);
  peer.on("error",()=>{}); await once(peer,"connect");
  try {
    const handshake=once(peer,"data");
    peer.write("CONNECT api.openai.com:443 HTTP/1.1\r\nHost: api.openai.com:443\r\nProxy-Authorization: Basic "+Buffer.from("job:fixture-token").toString("base64")+"\r\n\r\n");
    expect(String((await handshake)[0])).toContain("200 Connection Established");
    for(let i=0;i<6;i++){
      await new Promise(resolve=>setTimeout(resolve,50));
      expect(peer.destroyed).toBe(false);
      const result=once(peer,"data"); peer.write("still streaming");
      expect(String((await result)[0])).toBe("still streaming");
    }
    await once(peer,"close");
    expect(peer.destroyed).toBe(true);
  } finally { peer.destroy(); for(const socket of sockets)socket.destroy(); await new Promise<void>(resolve=>echo.close(()=>resolve())); }
});
