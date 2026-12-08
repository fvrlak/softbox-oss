import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsDialog } from "./SettingsDialog";
import { defaultDesktopPreferences } from "./desktopPreferences";
import { defaultDesktopWallpaperPreference } from "./desktopWallpaper";
const data = vi.hoisted(() => ({
  available: true,
  machine: true,
  query: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: (name: string, args: unknown) => {
    data.query(name, args);
    if (args === "skip") return undefined;
    if (name === "connections:status") return { workspace: {} };
    if (name === "machines:status")
      return {
        activeMachineId: data.machine ? "machine" : null,
        machines: data.machine
          ? [{ _id: "machine", runnerVersion: "7.0.0" }]
          : [],
      };
    return { available: data.available ? { version: "7.0.1" } : null };
  },
}));
vi.mock("./RunnerUpdates", () => ({
  RunnerUpdates: ({ machineId }: { machineId: string }) =>
    createElement("section", { "aria-label": "Runner updates" }, machineId),
}));
vi.mock("./SystemSettings", () => ({ SystemSettings: () => null }));
vi.mock("./MachineSettings", () => ({
  MachineSettings: () => createElement("p", null, "Machine controls"),
}));
vi.mock("./ConnectionSettings", () => ({
  ConnectionSettings: ({ onOpenUpdates }: { onOpenUpdates: () => void }) =>
    createElement("button", { onClick: onOpenUpdates }, "Update Codex"),
}));
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubEnv("VITE_WORKOS_AUTH", "1");
  data.available = true;
  data.machine = true;
  data.query.mockClear();
  localStorage.setItem("softbox.settings.category", "updates");
  HTMLElement.prototype.scrollTo = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllEnvs();
});
async function render() {
  await act(() =>
    root.render(
      createElement(SettingsDialog, {
        customWallpaper: {
          wallpaper: null,
          loading: false,
          busy: false,
          error: null,
          upload: vi.fn(),
          remove: vi.fn(),
        },
        wallpaperPreference: defaultDesktopWallpaperPreference,
        setWallpaperPreference: vi.fn(),
        preferences: defaultDesktopPreferences,
        setPreferences: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
}
it("shows a separate Updates page and keeps its badge in sync with availability", async () => {
  await render();
  const tab = document.querySelector<HTMLButtonElement>(
    ".settings-category--updates",
  )!;
  expect(tab.textContent).toBe("UpdatesUpdate available");
  expect(
    document.querySelector('[aria-label="Runner updates"]')?.textContent,
  ).toBe("machine");
  expect(
    document.querySelector<HTMLOptionElement>('option[value="updates"]')
      ?.textContent,
  ).toContain("update available");
  data.available = false;
  await render();
  expect(tab.textContent).toBe("Updates");
  expect(document.querySelector(".settings-update-badge")).toBeNull();
});
it("takes the Codex update shortcut directly to Updates", async () => {
  localStorage.setItem("softbox.settings.category", "harness");
  await render();
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.textContent === "Update Codex",
  )!;
  await act(() => button.click());
  expect(
    document.querySelector('[aria-label="Runner updates"]'),
  ).not.toBeNull();
  expect(localStorage.getItem("softbox.settings.category")).toBe("updates");
});
it("shows setup guidance without a badge or release query when no machine is connected", async () => {
  data.machine = false;
  await render();
  expect(document.body.textContent).toContain(
    "Connect a machine in Settings → Machines",
  );
  expect(document.querySelector(".settings-update-badge")).toBeNull();
  expect(data.query).toHaveBeenCalledWith("runnerUpdates:status", "skip");
});
it("does not subscribe to hosted update state in local mode", async () => {
  vi.stubEnv("VITE_WORKOS_AUTH", "0");
  await render();
  expect(document.body.textContent).toContain(
    "Software updates are available in your hosted workspace.",
  );
  expect(data.query.mock.calls.every(([, args]) => args === "skip")).toBe(true);
});
