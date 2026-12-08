import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ShellDock, type ShellDockProps } from "./ShellDock";
import { ConvexError } from "convex/values";
let root: Root;
let container: HTMLDivElement;
let props: ShellDockProps;
beforeEach(() => {
  localStorage.clear();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  props = {
    appName: "Snake",
    turns: [],
    suggestions: [],
    submitting: false,
    promptDisabled: false,
    selectionMode: null,
    selectionCount: 0,
    versionLabel: "v1",
    progress: null,
    queuedTooLong: false,
    returningToDesktop: false,
    onSend: vi.fn().mockResolvedValue(undefined),
    onSelectMode: vi.fn(),
    onClearSelection: vi.fn(),
    onBackToDesktop: vi.fn(),
    onOpenApps: vi.fn(),
    onOpenVersions: vi.fn(),
    onOpenPipeline: vi.fn(),
    onDraftConsumed: vi.fn(),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function render() {
  await act(async () => root.render(createElement(ShellDock, props)));
}
it("shows the actionable server message and preserves a rejected draft", async () => {
  const message = "This app belongs to another machine. Create an app on your connected machine.";
  const error = new ConvexError(message);
  error.message = "[CONVEX M(apps:submitPrompt)] Request ID: test Server Error Called by client";
  props.onSend = vi.fn().mockRejectedValue(error);
  props.incomingDraft = { id: "failed-send", text: "Make this blue" };
  await render();
  await act(async () => container.querySelector("form")!.dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true }),
  ));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(message);
  expect(container.querySelector("textarea")?.value).toBe("Make this blue");
});
it("opens chat, preserves the existing draft and waits for Send", async () => {
  await render();
  const input = container.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(input, "Keep the layout.");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    (
      container.querySelector('[aria-label="Close chat"]') as HTMLButtonElement
    ).click(),
  );
  props = {
    ...props,
    incomingDraft: {
      id: "voice-1",
      text: "Ask Codex to make this app darker.",
    },
  };
  await render();
  expect(container.querySelector("section")!.hidden).toBe(false);
  expect(input.value).toBe(
    "Keep the layout.\n\nAsk Codex to make this app darker.",
  );
  expect(document.activeElement).toBe(input);
  expect(props.onSend).not.toHaveBeenCalled();
  expect(props.onDraftConsumed).toHaveBeenCalledOnce();
  await render();
  expect(input.value.match(/Ask Codex/g)).toHaveLength(1);
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(props.onSend).toHaveBeenCalledExactlyOnceWith(
    "Keep the layout.\n\nAsk Codex to make this app darker.",
  );
  expect(input.value).toBe("");
});

it("switches every position and layout without remounting the draft and restores space when closed", async () => {
  const insets = vi.fn();
  props.onInsetsChange = insets;
  props.incomingDraft = { id: "draft", text: "Keep this draft" };
  await render();
  const input = container.querySelector("textarea")!;
  const chat = container.querySelector("#softbox-chat")!;
  await act(async () =>
    (
      container.querySelector(
        '[aria-label="Panel layout"]',
      ) as HTMLButtonElement
    ).click(),
  );
  for (const position of ["right", "left", "bottom"]) {
    await act(async () =>
      (
        container.querySelector(
          `input[value="${position}"]`,
        ) as HTMLInputElement
      ).click(),
    );
    expect(container.querySelector("textarea")).toBe(input);
    expect(container.querySelector("#softbox-chat")).toBe(chat);
    expect(input.value).toBe("Keep this draft");
    expect(insets.mock.lastCall?.[0][position]).toBeGreaterThan(0);
    await act(async () =>
      (
        container.querySelector('input[value="overlay"]') as HTMLInputElement
      ).click(),
    );
    expect(insets.mock.lastCall?.[0]).toEqual({ left: 0, right: 0, bottom: 0 });
    await act(async () =>
      (
        container.querySelector('input[value="docked"]') as HTMLInputElement
      ).click(),
    );
  }
  await act(async () =>
    (
      container.querySelector('[aria-label="Close chat"]') as HTMLButtonElement
    ).click(),
  );
  expect(insets.mock.lastCall?.[0]).toEqual({ left: 0, right: 0, bottom: 0 });
  await act(async () =>
    (
      container.querySelector(
        '[aria-controls="softbox-chat"][type="button"]',
      ) as HTMLButtonElement
    ).click(),
  );
  expect(insets.mock.lastCall?.[0].bottom).toBeGreaterThan(0);
  expect(input.value).toBe("Keep this draft");
});

it("supports keyboard resizing and restores the saved layout after remount", async () => {
  props.onInsetsChange = vi.fn();
  await render();
  await act(async () =>
    (
      container.querySelector(
        '[aria-label="Panel layout"]',
      ) as HTMLButtonElement
    ).click(),
  );
  await act(async () =>
    (
      container.querySelector('input[value="right"]') as HTMLInputElement
    ).click(),
  );
  const handle = container.querySelector('[role="separator"]')!;
  await act(async () =>
    handle.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        shiftKey: true,
        bubbles: true,
      }),
    ),
  );
  expect(handle.getAttribute("aria-valuenow")).toBe("470");
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(
    container
      .querySelector(".softbox-dock")
      ?.getAttribute("data-chat-position"),
  ).toBe("right");
  expect(
    container
      .querySelector('[role="separator"]')
      ?.getAttribute("aria-valuenow"),
  ).toBe("470");
});

it("switches views inside one window without releasing docked space or losing the draft", async () => {
  const insets = vi.fn();
  props.onInsetsChange = insets;
  props.incomingDraft = { id: "switcher-draft", text: "Keep my draft" };
  await render();
  await act(async () => (container.querySelector('[aria-label="Panel layout"]') as HTMLButtonElement).click());
  await act(async () => (container.querySelector('input[value="right"]') as HTMLInputElement).click());
  const reserved = insets.mock.lastCall?.[0];
  const window = container.querySelector(".dock-window")!;
  const input = container.querySelector("textarea")!;
  expect(window.contains(container.querySelector(".dock-controls"))).toBe(true);
  for (const panel of ["tools", "versions", "chat", "chat"]) {
    await act(async () => (container.querySelector(`button[aria-controls="softbox-${panel}"]`) as HTMLButtonElement).click());
    expect(container.querySelector(".dock-window")).toBe(window);
    expect(container.querySelector(".softbox-dock")?.getAttribute("data-chat-open")).toBe("true");
    expect(insets.mock.lastCall?.[0]).toEqual(reserved);
    expect((container.querySelector(`#softbox-${panel}`) as HTMLElement).hidden).toBe(false);
    expect(container.querySelector("textarea")).toBe(input);
    expect(input.value).toBe("Keep my draft");
  }
});
it("returns to the desktop from the toolbar and opens Task Manager from Tools",async()=>{
  props.onOpenPerformance=vi.fn();
  await render();
  const controls=container.querySelector('nav[aria-label="App controls"]')!;
  const exit=controls.querySelector<HTMLButtonElement>('[aria-label="Back to Desktop"]')!;
  expect(exit).not.toBeNull();
  expect(controls.querySelector('[aria-label="Open Task Manager"]')).toBeNull();
  await act(async()=>exit.click());
  expect(props.onBackToDesktop).toHaveBeenCalledOnce();
  await act(async()=>(controls.querySelector('[aria-controls="softbox-tools"]') as HTMLButtonElement).click());
  const task=[...container.querySelectorAll<HTMLButtonElement>('#softbox-tools button')].find(b=>b.textContent?.includes('Task Manager'))!;
  await act(async()=>task.click());
  expect(props.onOpenPerformance).toHaveBeenCalledOnce();
});
it("passes completed selections to native chat when Done is clicked",async()=>{
  props.selectionMode="elements";props.selectionCount=1;props.onUseSelection=vi.fn();
  await render();
  const done=[...container.querySelectorAll('button')].find(b=>b.textContent==='Done (1)')!;
  expect(props.onUseSelection).not.toHaveBeenCalled();
  await act(async()=>done.click());
  expect(props.onUseSelection).toHaveBeenCalledOnce();
  expect(props.onSelectMode).toHaveBeenCalledWith(null);
  expect(props.onSend).not.toHaveBeenCalled();
});
it("includes selected elements when Chat is opened without clicking Done", async () => {
  props.selectionMode = "elements"; props.selectionCount = 1; props.onUseSelection = vi.fn();
  await render();
  await act(() => container.querySelector<HTMLButtonElement>('[aria-controls="softbox-chat"]')!.click());
  expect(props.onUseSelection).toHaveBeenCalledOnce();
  expect(props.onSelectMode).toHaveBeenCalledWith(null);
  expect(props.onSend).not.toHaveBeenCalled();
});
