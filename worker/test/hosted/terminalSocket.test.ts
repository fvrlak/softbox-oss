// @vitest-environment node
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { WebSocket } from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { TerminalSocketServer } from "../../src/runner/terminalSocket";
import type { TerminalEvent } from "../../src/shared/codexTerminal";
import { TerminalAttachmentError } from "../../src/runner/terminalAttachments";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.useRealTimers();
});
async function fixture() {
  let listener: ((event: TerminalEvent) => void) | undefined;
  const detach = vi.fn(() => {
    listener = undefined;
  });
  const session = {
    id: "session-one",
    running: true,
    sequenceCursor: 7,
    attach: vi.fn((fn) => {
      listener = fn;
      return detach;
    }),
    snapshot: vi.fn(async () => ({
      sequence: 7,
      snapshot: "\x1b[2Jnative screen",
      size: { cols: 80, rows: 24 },
    })),
    write: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    close: vi.fn(),
    attachImage: vi.fn(async () => "/softbox/attachments/12345678-1234-4234-8234-123456789012.png"),
  };
  const manager = {
    open: vi.fn(async () => session),
    current: vi.fn((): typeof session | undefined => undefined),
  };
  let available = true;
  const bridge = new TerminalSocketServer(manager as any, () => available);
  const server: Server = createServer();
  bridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `ws://127.0.0.1:${(server.address() as any).port}/__softbox/codex-terminal/socket`;
  const sockets: WebSocket[] = [];
  cleanup.push(async () => {
    sockets.forEach((s) => s.terminate());
    bridge.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const connect = async (
    ticket: string,
    origin = "https://staging.softbox.ai",
  ) => {
    const socket = new WebSocket(url, { origin });
    sockets.push(socket);
    await once(socket, "open");
    const message = once(socket, "message");
    socket.send(JSON.stringify({ type: "attach", ticket }));
    return { socket, message };
  };
  return {
    bridge,
    server,
    url,
    sockets,
    manager,
    session,
    detach,
    connect,
    emit: (e: TerminalEvent) => listener?.(e),
    setAvailable: () => {
      available = false;
    },
  };
}
it("transfers a browser image on its authenticated app session and acknowledges storage without submitting a prompt", async () => {
  const f = await fixture();
  const grant = await f.bridge.issue("app", 1, { cols: 80, rows: 24 }, "https://staging.softbox.ai");
  const { socket, message } = await f.connect(grant.ticket);
  expect(JSON.parse((await message)[0].toString()).imageUploads).toBe(true);
  const result = once(socket, "message");
  const image = { type: "image", id: "12345678-1234-4234-8234-123456789012", mime: "image/png", data: Buffer.alloc(100_000, 1).toString("base64") };
  socket.send(JSON.stringify(image));
  expect(JSON.parse((await result)[0].toString())).toMatchObject({ type: "image-stored", id: image.id, path: "/softbox/attachments/12345678-1234-4234-8234-123456789012.png" });
  expect(f.session.attachImage).toHaveBeenCalledExactlyOnceWith(image);
  expect(f.session.write).not.toHaveBeenCalled();
  expect(socket.readyState).toBe(WebSocket.OPEN);
});
it.each([true, false])("reports an image failure without disconnecting or exposing host paths (public=%s)", async (publicError) => {
  const f = await fixture();
  f.session.attachImage.mockRejectedValueOnce(publicError ? new TerminalAttachmentError("Use a PNG, JPEG, or WebP image.") : new Error("/private/host/path"));
  const grant = await f.bridge.issue("app", 1, { cols: 80, rows: 24 }, "https://staging.softbox.ai");
  const { socket, message } = await f.connect(grant.ticket); await message;
  const result = once(socket, "message");
  socket.send(JSON.stringify({ type: "image", id: "12345678-1234-4234-8234-123456789012", mime: "image/png", data: "aaaa" }));
  const event = JSON.parse((await result)[0].toString());
  expect(event.type).toBe("image-error");
  expect(event.message).not.toContain("/private");
  if (publicError) expect(event.message).toContain("PNG");
  expect(socket.readyState).toBe(WebSocket.OPEN);
});

it("streams a screen and native controls; detach and reattach never replay input or stop the process", async () => {
  const f = await fixture();
  const issue = () =>
    f.bridge.issue(
      "app",
      1,
      { cols: 80, rows: 24 },
      "https://staging.softbox.ai",
    );
  const first = await f.connect((await issue()).ticket);
  expect(JSON.parse((await first.message)[0].toString())).toMatchObject({
    type: "ready",
    sessionId: "session-one",
    sequence: 7,
  });
  const output = once(first.socket, "message");
  f.emit({ type: "output", sequence: 8, data: "\x1b[32mlive 🐍" });
  expect(JSON.parse((await output)[0].toString()).data).toBe("\x1b[32mlive 🐍");
  first.socket.send(
    JSON.stringify({
      type: "input",
      data: "/model\r\x1b[200~multi\nline\x1b[201~",
    }),
  );
  first.socket.send(
    JSON.stringify({ type: "resize", size: { cols: 100, rows: 30 } }),
  );
  first.socket.send(JSON.stringify({ type: "interrupt" }));
  await vi.waitFor(() => expect(f.session.interrupt).toHaveBeenCalledOnce());
  expect(f.session.write).toHaveBeenCalledWith(
    "/model\r\x1b[200~multi\nline\x1b[201~",
  );
  first.socket.close();
  await once(first.socket, "close");
  await vi.waitFor(() => expect(f.detach).toHaveBeenCalledOnce());
  const second = await f.connect((await issue()).ticket);
  expect(JSON.parse((await second.message)[0].toString()).sessionId).toBe(
    "session-one",
  );
  expect(f.session.write).toHaveBeenCalledOnce();
  expect(f.session.close).not.toHaveBeenCalled();
});

it("denies wrong origins, ticket replay, arbitrary control commands and unavailable machines", async () => {
  const f = await fixture();
  const grant = await f.bridge.issue(
    "app",
    1,
    { cols: 80, rows: 24 },
    "https://staging.softbox.ai",
  );
  const wrong = await f.connect(grant.ticket, "https://other.example");
  wrong.message.catch(() => {});
  expect((await once(wrong.socket, "close"))[0]).toBe(4003);
  const valid = await f.connect(grant.ticket);
  await valid.message;
  const replay = await f.connect(grant.ticket);
  replay.message.catch(() => {});
  expect((await once(replay.socket, "close"))[0]).toBe(4003);
  valid.socket.send(
    JSON.stringify({ type: "input", data: "hello", appId: "other" }),
  );
  expect((await once(valid.socket, "close"))[0]).toBe(4003);
  expect(f.session.write).not.toHaveBeenCalled();
  f.setAvailable();
  await expect(
    f.bridge.issue(
      "app",
      1,
      { cols: 80, rows: 24 },
      "https://staging.softbox.ai",
    ),
  ).rejects.toThrow();
});

it("buffers output during a snapshot and omits output already represented in the restored screen", async () => {
  const f = await fixture();
  f.session.snapshot.mockImplementationOnce(async () => {
    f.emit({ type: "output", sequence: 6, data: "old" });
    f.emit({ type: "output", sequence: 8, data: "new" });
    return { sequence: 7, snapshot: "screen", size: { cols: 80, rows: 24 } };
  });
  const ticket = await f.bridge.issue(
    "app",
    1,
    { cols: 80, rows: 24 },
    "https://staging.softbox.ai",
  );
  const { socket } = await f.connect(ticket.ticket);
  const events: any[] = [];
  socket.on("message", (data) => events.push(JSON.parse(data.toString())));
  await vi.waitFor(() => expect(events).toHaveLength(2));
  expect(events.map((e) => e.type)).toEqual(["ready", "output"]);
  expect(events[1].sequence).toBe(8);
});
it("reconnects long chats without replaying megabytes of ANSI history into the snapshot buffer", async () => {
  const f = await fixture();
  f.session.attach.mockImplementation((listener: (event: TerminalEvent) => void, afterSequence?: number) => {
    if (afterSequence === undefined || afterSequence < 7) {
      // Below the native raw-output cap, but above the JSON snapshot-buffer
      // cap once terminal escape bytes are encoded. It is already in snapshot.
      listener({ type: "output", sequence: 7, data: "\x1b[31m".repeat(400_000) });
    }
    return f.detach;
  });
  const grant = await f.bridge.issue("app",1,{cols:80,rows:24},"https://staging.softbox.ai");
  const {socket,message}=await f.connect(grant.ticket);
  const ready=await Promise.race([message,once(socket,"close").then(()=>{throw Error("History overflow closed reconnect");})]);
  expect(JSON.parse(ready[0].toString()).type).toBe("ready");
  expect(f.session.attach).toHaveBeenCalledWith(expect.any(Function),7);
  expect(socket.readyState).toBe(WebSocket.OPEN);
});

it("renews an existing session while draining without admitting a new native process", async () => {
  const f = await fixture();
  f.manager.current.mockReturnValue(f.session);
  await f.bridge.issue(
    "app",
    1,
    { cols: 80, rows: 24 },
    "https://staging.softbox.ai",
    true,
  );
  expect(f.manager.open).not.toHaveBeenCalled();
  expect(f.manager.current).toHaveBeenCalledWith("app", 1);
  f.manager.current.mockReturnValueOnce(undefined);
  await expect(
    f.bridge.issue(
      "other",
      1,
      { cols: 80, rows: 24 },
      "https://staging.softbox.ai",
      true,
    ),
  ).rejects.toThrow();
});
it("reconnects a running native chat while setup blocks opening another process", async () => {
  const f = await fixture();
  f.manager.current.mockReturnValue(f.session);
  f.manager.open.mockRejectedValue(new Error("Connection setup is busy"));
  const ticket = await f.bridge.issue("app", 1, { cols: 80, rows: 24 }, "https://staging.softbox.ai", true);
  const { socket, message } = await f.connect(ticket.ticket);
  expect(JSON.parse((await message)[0].toString()).sessionId).toBe(f.session.id);
  expect(f.manager.open).not.toHaveBeenCalled();
  expect(f.session.close).not.toHaveBeenCalled();
  expect(socket.readyState).toBe(WebSocket.OPEN);
});

it("keeps the exit event attached when late input arrives during native cleanup", async () => {
  const f = await fixture();
  const grant = await f.bridge.issue("app", 1, { cols: 80, rows: 24 }, "https://staging.softbox.ai");
  const { socket, message } = await f.connect(grant.ticket);
  await message;
  f.session.running = false;
  socket.send(JSON.stringify({ type: "input", data: "late input" }));
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(socket.readyState).toBe(WebSocket.OPEN);
  expect(f.session.write).not.toHaveBeenCalled();
  const exit = once(socket, "message");
  f.emit({ type: "exit", exitCode: 0, signal: null });
  expect(JSON.parse((await exit)[0].toString()).type).toBe("exit");
});
it("renews access on the same socket without taking another snapshot or replaying input", async () => {
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout","Date"]});
  const f=await fixture();
  const issue=()=>f.bridge.issue("app",1,{cols:80,rows:24},"https://staging.softbox.ai");
  const {socket,message}=await f.connect((await issue()).ticket);
  expect(JSON.parse((await message)[0].toString()).renewAfterMs).toBe(30000);
  await vi.advanceTimersByTimeAsync(30000);
  const ticket=(await issue()).ticket;
  const renewed=once(socket,"message");
  socket.send(JSON.stringify({type:"renew",ticket}));
  expect(JSON.parse((await renewed)[0].toString())).toEqual({type:"renewed"});
  await vi.advanceTimersByTimeAsync(31000);
  expect(socket.readyState).toBe(WebSocket.OPEN);
  expect(f.session.attach).toHaveBeenCalledOnce();
  expect(f.session.snapshot).toHaveBeenCalledOnce();
  expect(f.session.write).not.toHaveBeenCalled();
  const output=once(socket,"message");
  f.emit({type:"output",sequence:8,data:"still connected"});
  expect(JSON.parse((await output)[0].toString()).data).toBe("still connected");
  const closed=once(socket,"close");
  await vi.advanceTimersByTimeAsync(30000);
  expect((await closed)[0]).toBe(4000);
  expect(f.session.close).not.toHaveBeenCalled();
});
it("coalesces a large terminal stream into snapshots and renews its bounded allowance without disconnecting", async () => {
  vi.useFakeTimers({toFake:["Date"]});
  const f=await fixture();
  const issue=()=>f.bridge.issue("app",1,{cols:80,rows:24},"https://staging.softbox.ai");
  const {socket,message}=await f.connect((await issue()).ticket); await message;
  let renewals=0;
  vi.setSystemTime(Date.now()+6000);
  for(let i=0;i<128;i++) {
    const next=once(socket,"message");
    f.emit({type:"output",sequence:8+i,data:"\x1b[32m"+"x".repeat(64000)});
    const event=JSON.parse((await next)[0].toString());
    if(event.type==="renew-required") {
      const renewed=once(socket,"message");
      const restored=new Promise<any>(resolve=>{
        const listener=(raw:any)=>{const e=JSON.parse(raw.toString());if(e.type==="ready"){socket.off("message",listener);resolve(e)}};
        socket.on("message",listener);
      });
      socket.send(JSON.stringify({type:"renew",ticket:(await issue()).ticket}));
      expect(JSON.parse((await renewed)[0].toString()).type).toBe("renewed");
      expect((await restored).sessionId).toBe("session-one");
      renewals++;
      vi.setSystemTime(Date.now()+6000);
    } else expect(event.type).toBe("output");
  }
  expect(renewals).toBeGreaterThanOrEqual(2);
  expect(socket.readyState).toBe(WebSocket.OPEN);
  expect(f.session.close).not.toHaveBeenCalled();
  socket.send(JSON.stringify({type:"input",data:"still usable"}));
  await vi.waitFor(()=>expect(f.session.write).toHaveBeenCalledExactlyOnceWith("still usable"));
});
it.each(["replayed","other-session","other-origin","expired","unavailable"])("rejects a %s renewal ticket",async(kind)=>{
  const f=await fixture();
  const initial=await f.bridge.issue("app",1,{cols:80,rows:24},"https://staging.softbox.ai");
  const {socket,message}=await f.connect(initial.ticket);await message;
  if(kind==="other-session")f.manager.open.mockResolvedValueOnce({...f.session,id:"another-session"});
  const grant=kind==="replayed"?initial:await f.bridge.issue("app",1,{cols:80,rows:24},kind==="other-origin"?"https://other.example":"https://staging.softbox.ai");
  if(kind==="expired"){vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(Date.now()+31000);}
  if(kind==="unavailable")f.setAvailable();
  const closed=once(socket,"close");
  socket.send(JSON.stringify({type:"renew",ticket:grant.ticket}));
  expect((await closed)[0]).toBe(4003);
  expect(f.session.write).not.toHaveBeenCalled();
});

it("keeps Codex and OpenCode socket grants separate on the same runner", async () => {
  const f = await fixture();
  const openCode = new TerminalSocketServer(f.manager as any, () => true, "opencode");
  openCode.attach(f.server);
  cleanup.push(async () => openCode.close());
  const origin = "https://staging.softbox.ai";
  const wrong = await f.bridge.issue("app", 1, { cols: 80, rows: 24 }, origin);
  const connect = async (ticket: string) => {
    const socket = new WebSocket(f.url.replace("codex-terminal", "opencode-terminal"), { origin });
    f.sockets.push(socket);
    await once(socket, "open");
    return socket;
  };
  const denied = await connect(wrong.ticket);
  const closed = once(denied, "close");
  denied.send(JSON.stringify({ type: "attach", ticket: wrong.ticket }));
  expect((await closed)[0]).toBe(4003);
  const grant = await openCode.issue("app", 1, { cols: 80, rows: 24 }, origin);
  const allowed = await connect(grant.ticket);
  const ready = once(allowed, "message");
  allowed.send(JSON.stringify({ type: "attach", ticket: grant.ticket }));
  expect(JSON.parse((await ready)[0].toString())).toMatchObject({ type: "ready", snapshot: "\u001b[2Jnative screen", imageUploads: true });
});
