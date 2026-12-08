import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ShellHostSurface } from "./ShellHostSurface";
import { useAppCreation } from "./useAppCreation";

vi.hoisted(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as any;
});
vi.mock("./ShellDesktopContextMenu", () => ({
  ShellDesktopContextMenu: ({
    children,
    onCreateApp,
  }: {
    children: ReactNode;
    onCreateApp: () => void;
  }) =>
    createElement(
      "div",
      null,
      createElement("button", { onClick: onCreateApp }, "New app"),
      children,
    ),
}));
vi.mock("./SettingsDialog", () => ({ SettingsDialog: () => null }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});
const response = (payload: unknown) =>
  new Response(JSON.stringify(payload), { status: 200 });
const appId = "app_test1234";
const preview = "data:image/png;base64,aWNvbg==";

async function fixture(
  fetch: ReturnType<typeof vi.fn>,
  iconDescription?: string,
) {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetch);
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const openSwitcher = vi.fn();
  const selectApp = vi.fn();
  let creationState: ReturnType<typeof useAppCreation>;
  function Harness({
    apps = [],
    visible = true,
  }: {
    apps?: any[];
    visible?: boolean;
  }) {
    creationState = useAppCreation();
    return visible
      ? createElement(ShellHostSurface, {
          apps,
          content: {} as any,
          selectedAppId: null,
          canCreateApp: true,
          appCreation: creationState,
          onOpenApps: openSwitcher,
          onSelectApp: selectApp,
        })
      : null;
  }
  const render = async (apps: any[] = [], visible = true) =>
    act(async () => root.render(createElement(Harness, { apps, visible })));
  await render();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((b) => b.textContent === "New app")!
      .click(),
  );
  await act(async () => {
    const name = container.querySelector("#create-app-name")!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(name, "Budget");
    name.dispatchEvent(new Event("input", { bubbles: true }));
    if (iconDescription) {
      const icon = container.querySelector("#create-app-icon")!;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(icon, iconDescription);
      icon.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Create app")!
      .click(),
  );
  return {
    container,
    render,
    openSwitcher,
    selectApp,
    state: () => creationState!,
    clean: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

test("shows a pulsing tile immediately, previews the generated icon, and waits for the desktop subscription", async () => {
  let accept!: (value: Response) => void;
  const fetch = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          accept = resolve;
        }),
    )
    .mockResolvedValueOnce(
      response({
        ok: true,
        pending: true,
        operationId: "op",
        appId,
        iconSrc: preview,
      }),
    )
    .mockResolvedValueOnce(
      response({ ok: true, pending: false, operationId: "op", appId }),
    );
  const f = await fixture(fetch);
  try {
    expect(f.container.querySelector('[role="dialog"]')).toBeNull();
    expect(f.container.textContent).toContain("Creating…");
    expect(f.container.querySelector(".desktop-creation-pulse")).not.toBeNull();
    const tile = f.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Budget — Creating…"]',
    )!;
    expect(tile.getAttribute("aria-disabled")).toBe("true");
    await act(async () => tile.click());
    expect(f.selectApp).not.toHaveBeenCalled();
    expect(f.openSwitcher).not.toHaveBeenCalled();
    await act(async () =>
      accept(response({ ok: true, pending: true, operationId: "op" })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(f.container.querySelector("img")?.getAttribute("src")).toBe(preview);
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(f.container.textContent).toContain("Creating…");
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({
      operationId: "op",
      includeIcon: false,
    });
    const previousLayout = JSON.parse(
      localStorage.getItem("softbox:desktop-icon-layout:v1")!,
    );
    await f.render([
      {
        appId,
        name: "Budget",
        activeVersion: { versionNumber: 1 },
        iconAssetPath: "/icon.png",
      },
    ]);
    expect(f.container.textContent).not.toContain("Creating…");
    expect(
      f.container.querySelectorAll('button[aria-label="Budget"]'),
    ).toHaveLength(1);
    expect(
      JSON.parse(localStorage.getItem("softbox:desktop-icon-layout:v1")!)[
        appId
      ],
    ).toBe(Object.values(previousLayout)[0]);
    await act(async () =>
      f.container
        .querySelector<HTMLButtonElement>('button[aria-label="Budget"]')!
        .click(),
    );
    expect(f.selectApp).toHaveBeenCalledWith(appId);
    expect(f.openSwitcher).not.toHaveBeenCalled();
    expect(f.state().creations).toHaveLength(0);
  } finally {
    await f.clean();
  }
});

test.each(["server", "network"])(
  "shows failure and retries a %s failure without opening the switcher",
  async (mode) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        response({ ok: true, pending: true, operationId: "op", appId }),
      );
    if (mode === "server")
      fetch.mockResolvedValueOnce(
        response({ ok: false, error: "OpenAI key required." }),
      );
    else fetch.mockRejectedValueOnce(new Error("Network unavailable."));
    fetch.mockResolvedValueOnce(
      response({ ok: true, pending: false, operationId: "op", appId }),
    );
    const f = await fixture(fetch);
    try {
      await act(async () => vi.advanceTimersByTimeAsync(1500));
      expect(f.container.textContent).toContain("Creation failed — Retry");
      expect(f.container.querySelector(".desktop-creation-pulse")).toBeNull();
      const retry = f.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Budget — Creation failed — Retry"]',
      )!;
      expect(retry.title).toBe(
        mode === "server" ? "OpenAI key required." : "Network unavailable.",
      );
      await act(async () => retry.click());
      expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual(
        mode === "server"
          ? { name: "Budget" }
          : { operationId: "op", includeIcon: true },
      );
      expect(f.container.textContent).toContain("Creating…");
      expect(f.openSwitcher).not.toHaveBeenCalled();
    } finally {
      await f.clean();
    }
  },
);

test("keeps polling when the desktop is unmounted to open another app", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      response({ ok: true, pending: true, operationId: "op", appId }),
    )
    .mockResolvedValueOnce(
      response({ ok: true, pending: false, operationId: "op", appId }),
    );
  const f = await fixture(fetch);
  try {
    await f.render([], false);
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(f.state().creations[0].status).toBe("complete");
    await f.render([
      { appId, name: "Budget", activeVersion: { versionNumber: 1 } },
    ]);
    expect(
      f.container.querySelector('button[aria-label="Budget"]'),
    ).not.toBeNull();
  } finally {
    await f.clean();
  }
});

test.each([false, true])(
  "creates an app with an optional icon brief (Images connected: %s)",
  async (connected) => {
    const fetch = vi
      .fn()
      .mockImplementation(async (path: string) =>
        path === "/healthz"
          ? response({ ready: true, features: connected ? ["images"] : [] })
          : response({ ok: true, pending: false, operationId: "op", appId }),
      );
    const f = await fixture(fetch, "A green snake");
    try {
      expect(f.state().creations[0].status).toBe("complete");
      expect(f.container.textContent).not.toContain("Creation failed");
      const creation = fetch.mock.calls.find(
        ([path]) => path === "/__softbox/create-app",
      )!;
      expect(JSON.parse(creation[1].body)).toEqual(
        connected
          ? { name: "Budget", iconDescription: "A green snake" }
          : { name: "Budget" },
      );
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      await f.clean();
    }
  },
);
