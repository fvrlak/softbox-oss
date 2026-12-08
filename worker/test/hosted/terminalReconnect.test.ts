// @vitest-environment node
import { createServer } from "node:http";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { WebSocket } from "ws";
import { expect, it, vi } from "vitest";
import { CodexTerminalSession } from "../../src/harnesses/codexTerminal";
import { TerminalSocketServer } from "../../src/runner/terminalSocket";

it("restores a real emulator with megabytes of ANSI history through thirty network reconnects without restarting or replaying input", async () => {
  const child=Object.assign(new EventEmitter(),{
    stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
  });
  const inputs:Buffer[]=[];
  child.stdin.on("data",data=>inputs.push(Buffer.from(data)));
  const close=vi.fn(async()=>{child.emit("close",0,null)});
  const session=new CodexTerminalSession("app",1,{child,close,resize:async()=>{}} as any,async()=>{},{cols:80,rows:24});
  const manager={current:()=>session,open:vi.fn()};
  const bridge=new TerminalSocketServer(manager as any,()=>true);
  const server=createServer(); bridge.attach(server);
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  const address=server.address() as {port:number};
  const sockets:WebSocket[]=[];
  try {
    // A native TUI repeatedly clears/redraws the same cells. Raw history stays
    // bounded, but replaying it as JSON exceeds the old connection allowance.
    for(let i=0;i<40;i++) {
      child.stdout.write("\x1b[H\x1b[2K".repeat(8000)+"Pinball alive");
      await session.snapshot();
    }
    for(let i=0;i<30;i++) {
      const ticket=await bridge.issue("app",1,{cols:80,rows:24},"https://staging.softbox.ai");
      const socket=new WebSocket(`ws://127.0.0.1:${address.port}/__softbox/codex-terminal/socket`,{origin:"https://staging.softbox.ai"});
      sockets.push(socket); await once(socket,"open");
      const ready=once(socket,"message");
      socket.send(JSON.stringify({type:"attach",ticket:ticket.ticket}));
      const event=JSON.parse((await ready)[0].toString());
      expect(event.type).toBe("ready");
      expect(event.sessionId).toBe(session.id);
      expect(event.snapshot).toContain("Pinball alive");
      if(i===0) {
        socket.send(JSON.stringify({type:"input",data:"one user draft"}));
        await vi.waitFor(()=>expect(Buffer.concat(inputs).toString()).toBe("one user draft"));
      }
      const output=once(socket,"message");
      child.stdout.write(`\x1b[HPinball alive ${i}`);
      expect(JSON.parse((await output)[0].toString()).type).toBe("output");
      const ended=once(socket,"close");socket.close();await ended;
      expect(session.running).toBe(true);
      expect(close).not.toHaveBeenCalled();
    }
    expect(manager.open).not.toHaveBeenCalled();
    expect(Buffer.concat(inputs).toString()).toBe("one user draft");
  } finally {
    sockets.forEach(socket=>socket.terminate());bridge.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await session.close();
  }
},15000);
