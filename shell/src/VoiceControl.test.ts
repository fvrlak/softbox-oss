import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { VoiceControl } from "./VoiceControl";

const backend = vi.hoisted(() => ({
  connections: { typesafe: true },
  machine: { status: "ready", operation: null as string | null },
  power: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: (name: string) =>
    name === "connections:status" ? backend.connections : backend.machine,
  useMutation: () => backend.power,
}));
vi.mock("./ConnectionSettings", () => ({ ConnectionSettings: () => null }));
let root: Root;
let container: HTMLDivElement;
const onOpenApp = vi.fn();
const onCloseApp = vi.fn();
const onDraftEdit = vi.fn();
const request = vi.fn();
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  backend.connections = { typesafe: true };
  backend.machine = { status: "ready", operation: null };
  backend.power.mockReset().mockResolvedValue({ accepted: true });
  onOpenApp.mockReset().mockResolvedValue(undefined);
  onCloseApp.mockReset();
  onDraftEdit.mockReset();
  request.mockReset();
  vi.stubGlobal("fetch", request);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function render(focusedAppId: string | null = "snake") {
  await act(async () =>
    root.render(
      createElement(VoiceControl, {
        shellId: "shell",
        focusedAppId,
        apps: [
          { appId: "snake", name: "Snake" },
          { appId: "calendar", name: "Calendar" },
        ],
        disabled: false,
        onOpenApp,
        onCloseApp,
        onDraftEdit,
      }),
    ),
  );
}
async function send(text: string) {
  await act(async () =>
    (
      container.querySelector(
        '[aria-label="Show voice commands"]',
      ) as HTMLButtonElement
    ).click(),
  );
  const input = container.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
const answer = (action: string, appId: string | null = null) => ({
  ok: true,
  json: async () => ({ kind: "action", command: { action, appId } }),
});
it("hands the original transcript to the current app's draft without executing work", async () => {
  request.mockResolvedValue(answer("edit_app", "snake"));
  await render();
  await send("Ask Codex to make this app darker, please.");
  expect(onDraftEdit).toHaveBeenCalledExactlyOnceWith(
    "snake",
    "Ask Codex to make this app darker, please.",
  );
  expect(onOpenApp).not.toHaveBeenCalled();
  expect(backend.power).not.toHaveBeenCalled();
});
it("does not draft for a different app", async () => {
  request.mockResolvedValue(answer("edit_app", "calendar"));
  await render();
  await send("make Calendar darker");
  expect(onDraftEdit).not.toHaveBeenCalled();
  expect(container.textContent).toContain("open app changed");
});
it("shows a power confirmation and makes no power request until confirmed", async () => {
  request.mockResolvedValue(answer("restart"));
  await render();
  await send("restart my computer");
  expect(document.body.textContent).toContain("Restart your machine?");
  expect(backend.power).not.toHaveBeenCalled();
  const restart = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Restart",
  )!;
  await act(async () => restart.click());
  expect(backend.power).toHaveBeenCalledExactlyOnceWith({ action: "restart" });
});
it("opens an allowed app and routes close through the existing confirmation", async () => {
  request.mockResolvedValueOnce(answer("open_app", "calendar"));
  await render();
  await send("open Calendar");
  expect(onOpenApp).toHaveBeenCalledWith("calendar");
  request.mockResolvedValueOnce(answer("close_app", "snake"));
  // Collapse first so send can expand the panel again.
  await act(async () =>
    (
      container.querySelector(
        '[aria-label="Show voice commands"]',
      ) as HTMLButtonElement
    ).click(),
  );
  await send("close this app");
  expect(onCloseApp).toHaveBeenCalledOnce();
  expect(backend.power).not.toHaveBeenCalled();
});
it("aborts and discards a late result after the focused app changes", async () => {
  let resolve!: (response: unknown) => void;
  request.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await render();
  await send("open Calendar");
  const signal = request.mock.calls[0][1].signal;
  await render(null);
  expect(signal.aborted).toBe(true);
  await act(async () => resolve(answer("open_app", "calendar")));
  expect(onOpenApp).not.toHaveBeenCalled();
});
it("refuses an app absent from the latest catalog", async () => {
  request.mockResolvedValue(answer("open_app", "foreign"));
  await render();
  await send("open foreign");
  expect(onOpenApp).not.toHaveBeenCalled();
  expect(container.textContent).toContain("no longer available");
});
it("cancels a pending command on Escape and disables commands during maintenance", async () => {
  let resolve!: (response: unknown) => void;
  request.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await render();
  await send("shut down");
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
  );
  await act(async () => resolve(answer("shutdown")));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(backend.power).not.toHaveBeenCalled();
  backend.machine.operation = "deploy:1";
  await render();
  expect(
    (
      container.querySelector(
        '[aria-label="Hold to talk"]',
      ) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});
