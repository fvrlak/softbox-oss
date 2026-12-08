import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { CodexTerminal } from "./CodexTerminal";
const mocks = vi.hoisted(() => ({
  reset: vi.fn(),
  write: vi.fn(),
  input: null as null | ((s: string) => void),
  options: { disableStdin: true },
  keyHandler: null as null | ((event: KeyboardEvent) => boolean),
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = mocks.options;
    cols = 80;
    rows = 24;
    parser = { registerCsiHandler: () => ({ dispose: vi.fn() }) };
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { mocks.keyHandler = handler; }
    dispose() {}
    resize() {}
    focus() {}
    reset = mocks.reset;
    write(s: string, done?: () => void) {
      mocks.write(s);
      done?.();
    }
    onData(fn: (s: string) => void) {
      mocks.input = fn;
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 1;
  bufferedAmount = 0;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
    this.onclose?.();
  });
  onopen?: () => void;
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor() {
    Socket.instances.push(this);
  }
  event(e: unknown) {
    this.onmessage?.({ data: JSON.stringify(e) });
  }
}
let root: Root, container: HTMLDivElement, request: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  Socket.instances = [];
  mocks.reset.mockClear();
  mocks.write.mockClear();
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  request = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      url: "wss://machine.example/socket",
      ticket: "ticket",
      sessionId: "session",
    }),
  }));
  vi.stubGlobal("fetch", request);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function open(imageUploads = true) {
  await act(async () =>
    root.render(
      createElement(CodexTerminal, {
        appId: "app",
        connectionRevision: 1,
        visible: true,
      }),
    ),
  );
  const socket = Socket.instances[0];
  await act(async () => {
    socket.onopen?.();
    socket.event({
      type: "ready",
      sessionId: "session",
      sequence: 1,
      snapshot: "screen",
      size: { cols: 80, rows: 24 },
      renewAfterMs: 30000,
      imageUploads,
    });
  });
  return socket;
}
it("keeps the terminal and input active across repeated access renewals", async () => {
  const socket = await open();
  for (let i = 0; i < 3; i++) {
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(socket.send).toHaveBeenLastCalledWith(
      JSON.stringify({ type: "renew", ticket: "ticket" }),
    );
    await act(async () => socket.event({ type: "renewed" }));
    expect(mocks.options.disableStdin).toBe(false);
    expect(container.textContent).not.toContain("Connecting");
  }
  expect(request).toHaveBeenCalledTimes(4);
  expect(Socket.instances).toHaveLength(1);
  expect(mocks.reset).toHaveBeenCalledTimes(1);
  expect(socket.close).not.toHaveBeenCalled();
  mocks.input?.("hello");
  expect(socket.send).toHaveBeenLastCalledWith(
    JSON.stringify({ type: "input", data: "hello" }),
  );
});
function pasteImage(file = new File(["png"], "reference.png", { type: "image/png" })) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [file] } });
  container.querySelector(".codex-terminal-screen")!.dispatchEvent(event);
  return event;
}
it("uploads a browser clipboard image and pastes only its acknowledged native path", async () => {
  const socket = await open();
  vi.stubGlobal("FileReader", class {
    result = "data:image/png;base64,iVBORw0KGgo=";
    onload?: () => void;
    readAsDataURL() { this.onload?.(); }
  });
  let event!: Event;
  await act(() => { event = pasteImage(); });
  expect(event.defaultPrevented).toBe(true);
  const upload = socket.send.mock.calls.map(([data]) => JSON.parse(data)).find(data => data.type === "image");
  expect(upload).toMatchObject({ mime: "image/png", data: "iVBORw0KGgo=" });
  expect(mocks.options.disableStdin).toBe(true);
  expect(socket.send.mock.calls.some(([data]) => JSON.parse(data).type === "input")).toBe(false);
  const path = "/softbox/attachments/12345678-1234-4234-8234-123456789012.png";
  await act(() => socket.event({ type: "image-stored", id: upload.id, path }));
  expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "input", data: "\x1b[200~" + path + "\x1b[201~" }));
  expect(container.textContent).toContain("Image added to Codex’s draft");
  expect(mocks.options.disableStdin).toBe(false);
});
it("keeps older runners connected and explains the update needed for image paste", async () => {
  const socket = await open(false);
  await act(() => { pasteImage(); });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Settings → Updates");
  expect(socket.send.mock.calls.some(([data]) => JSON.parse(data).type === "image")).toBe(false);
  expect(socket.close).not.toHaveBeenCalled();
});
it("reports oversized images without sending them to the runner", async () => {
  const socket = await open();
  await act(() => { pasteImage(new File([new Uint8Array(2_000_001)], "large.png", { type: "image/png" })); });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("at most 2 MB");
  expect(socket.send.mock.calls.some(([data]) => JSON.parse(data).type === "image")).toBe(false);
});
it("pastes selection context as one native paste without submitting it, and confirms what was included", async () => {
  const socket = await open();
  const text = "Use these selected parts:\n\nSelected UI target:\n- selector: #save\n- text: Save";
  const consumed = vi.fn();
  await act(() => root.render(createElement(CodexTerminal, {
    appId: "app", connectionRevision: 1, visible: true,
    incomingDraft: { id: "selection", text }, onDraftConsumed: consumed,
  })));
  expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "input", data: "\x1b[200~" + text + "\x1b[201~" }));
  expect(container.querySelector("details")?.textContent).toContain("#save");
  expect(consumed).toHaveBeenCalledTimes(1);
  expect(socket.send.mock.calls.some(([data]) => JSON.parse(data).data === "\r")).toBe(false);
});
it("lets the browser handle paste shortcuts without sending remote Ctrl+V", async () => {
  await open();
  expect(mocks.keyHandler?.(new KeyboardEvent("keydown", { key: "v", ctrlKey: true }))).toBe(false);
  expect(mocks.keyHandler?.(new KeyboardEvent("keydown", { key: "v", metaKey: true }))).toBe(false);
  expect(mocks.keyHandler?.(new KeyboardEvent("keydown", { key: "a" }))).toBe(true);
});
it("retries a temporary renewal failure without resetting the screen or disabling input", async () => {
  const socket = await open();
  request.mockRejectedValueOnce(new Error("temporary outage"));
  await act(async () => vi.advanceTimersByTimeAsync(30000));
  expect(mocks.options.disableStdin).toBe(false);
  expect(socket.close).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(socket.send).toHaveBeenLastCalledWith(
    JSON.stringify({ type: "renew", ticket: "ticket" }),
  );
  expect(mocks.reset).toHaveBeenCalledTimes(1);
});
it("closes access when renewal is denied", async () => {
  const socket = await open();
  request.mockResolvedValueOnce({
    ok: false,
    status: 403,
    json: async () => ({ error: "Denied" }),
  });
  await act(async () => vi.advanceTimersByTimeAsync(30000));
  expect(socket.close).toHaveBeenCalledWith(4003, "Terminal access changed");
  expect(mocks.options.disableStdin).toBe(true);
});

it.each([false, true])("recovers a socket that never restores a screen (opened=%s), ignoring late events", async (opened) => {
  await act(() => root.render(createElement(CodexTerminal, { appId: "app", connectionRevision: 1, visible: true })));
  const stalled = Socket.instances[0];
  if (opened) await act(() => stalled.onopen?.());
  await act(() => vi.advanceTimersByTimeAsync(21_000));
  expect(stalled.close).toHaveBeenCalled();
  expect(Socket.instances).toHaveLength(2);
  const current = Socket.instances[1];
  const ready = { type: "ready", sessionId: "session", sequence: 2, snapshot: "restored", size: { cols: 80, rows: 24 }, renewAfterMs: 30000 };
  await act(() => { stalled.event(ready); current.onopen?.(); current.event(ready); });
  expect(mocks.write).toHaveBeenCalledExactlyOnceWith("restored");
  expect(mocks.options.disableStdin).toBe(false);
  expect(container.textContent).not.toContain("Reconnecting");
});

it("recovers a lost renewal acknowledgement and retains the last screen while reconnecting", async () => {
  const socket = await open();
  await act(() => vi.advanceTimersByTimeAsync(41_000));
  expect(socket.close).toHaveBeenCalled();
  expect(Socket.instances).toHaveLength(2);
  expect(mocks.reset).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Reconnect");
});

it("renews a busy output stream on demand without replacing its socket or replaying user input", async () => {
  const socket = await open();
  mocks.input?.("draft");
  for (let i=0; i<5; i++) {
    await act(() => socket.event({ type: "renew-required" }));
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(() => socket.event({ type: "renewed" }));
  }
  expect(socket.send.mock.calls.filter(([raw]) => JSON.parse(raw).type === "renew")).toHaveLength(5);
  expect(socket.send.mock.calls.filter(([raw]) => JSON.parse(raw).type === "input")).toHaveLength(1);
  expect(Socket.instances).toHaveLength(1);
  expect(socket.close).not.toHaveBeenCalled();
});

it("detects a silent connection when returning from a suspended tab", async () => {
  const socket = await open();
  await act(() => socket.event({ type: "ready", sessionId: "session", sequence: 2, snapshot: "screen", size: {cols:80,rows:24}, renewAfterMs:30000, heartbeatMs:15000 }));
  const now = vi.spyOn(performance, "now").mockReturnValue(120_000);
  await act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(socket.close).toHaveBeenCalled();
  expect(mocks.options.disableStdin).toBe(true);
  now.mockRestore();
});

it("survives thirty disconnects while preserving drafts and ignoring old socket callbacks", async () => {
  let socket = await open();
  mocks.input?.("only once");
  for(let i=0;i<30;i++) {
    const old = socket;
    await act(() => old.close());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    socket = Socket.instances.at(-1)!;
    await act(() => {
      socket.onopen?.();
      socket.event({ type:"ready",sessionId:"session",sequence:i+2,snapshot:"same native process",size:{cols:80,rows:24},renewAfterMs:30000 });
      old.onclose?.();
      old.event({type:"output",sequence:99999,data:"stale output"});
    });
    expect(mocks.options.disableStdin).toBe(false);
  }
  expect(Socket.instances).toHaveLength(31);
  expect(mocks.write).not.toHaveBeenCalledWith("stale output");
  expect(Socket.instances.flatMap(s=>s.send.mock.calls).filter(([raw])=>JSON.parse(raw).type==="input")).toHaveLength(1);
});

it("opens OpenCode through its own terminal route and forwards native input", async () => {
  await act(async () => root.render(createElement(CodexTerminal, {
    harness: "opencode", appId: "app", connectionRevision: 1, visible: true,
  })));
  expect(request.mock.calls[0][0]).toBe("/__softbox/apps/app/opencode-terminal");
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ connectionRevision: 1, size: { cols: 80, rows: 24 } });
  expect(container.querySelector('[aria-label="OpenCode terminal"]')).not.toBeNull();
  const socket = Socket.instances[0];
  await act(async () => {
    socket.onopen?.();
    socket.event({ type: "ready", sessionId: "session", sequence: 0, snapshot: "OpenCode native screen", size: { cols: 80, rows: 24 } });
  });
  mocks.input?.("/models\r");
  expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "input", data: "/models\r" }));
});
