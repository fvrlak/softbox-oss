import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ShellHostSurface } from "./ShellHostSurface";
import { DesktopActionCard } from "./DesktopActionCard";

vi.mock("./SettingsDialog", () => ({ SettingsDialog: () => null }));
vi.hoisted(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
});
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach(root => root.unmount()));
  document.body.innerHTML = "";
  window.localStorage.clear();
  vi.restoreAllMocks();
});
async function render(element: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  await act(async () => container.querySelector("[data-app-context-menu-trigger]")!.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
  ));
}
async function select(label: string) {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label);
  expect(item).toBeDefined();
  await act(async () => item!.click());
}
test("right-click offers Open even without additional actions", async () => {
  const open = vi.fn();
  await render(createElement(DesktopActionCard, { title: "Notes", onClick: open }));
  await select("Open");
  expect(open).toHaveBeenCalledOnce();
});
async function desktop(uninstall: (appId: string) => Promise<unknown>) {
  await render(createElement(ShellHostSurface, {
    content: {} as any,
    apps: [{ appId: "app_test1234", name: "Notes" }],
    selectedAppId: null,
    appCreation: { creations: [], acknowledge: vi.fn() } as any,
    onOpenApps: vi.fn(),
    onSelectApp: vi.fn(),
    onUninstallApp: uninstall,
  }));
}
test("desktop right-click wires confirmed uninstall to the selected app", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const uninstall = vi.fn().mockResolvedValue({ deleted: true, purgeQueued: true });
  await desktop(uninstall);
  await select("Uninstall");
  expect(uninstall).toHaveBeenCalledWith("app_test1234");
});
test("cancelling uninstall leaves the app untouched", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(false);
  const uninstall = vi.fn();
  await desktop(uninstall);
  await select("Uninstall");
  expect(uninstall).not.toHaveBeenCalled();
});
test("uninstall failures are shown to the user", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await desktop(vi.fn().mockRejectedValue(new Error("Connection lost")));
  await select("Uninstall");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Connection lost");
});
