import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { MachineSettings } from "./MachineSettings";
const data = vi.hoisted(() => ({
  connected: false,
  setup: null as any,
  vpsSetup: null as any,
  mutation: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: data.mutation }),
  useQuery: (name: string) =>
    name === "connections:status"
      ? { daytona: data.connected, workspace: null }
      : name === "daytonaSetup:status"
        ? data.setup
        : name === "vpsSetup:status"
          ? data.vpsSetup
          : undefined,
}));
vi.mock("./PowerSettings", () => ({ PowerSettings: () => null }));
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.stubEnv("VITE_WORKOS_AUTH", "1");
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  data.connected = false;
  data.setup = null;
  data.vpsSetup = null;
  data.mutation.mockReset().mockResolvedValue({ accepted: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
});
async function render() {
  await act(async () => root.render(createElement(MachineSettings)));
}
function button(text: string) {
  return [...container.querySelectorAll("button")].find(
    (b) => b.textContent === text,
  )!;
}
it("guides a fresh account from an infrastructure key to automatic setup without pairing fields", async () => {
  await render();
  expect(button("Set up my machine").disabled).toBe(true);
  expect(container.textContent).toContain("Save your Daytona API key");
  expect(container.querySelector("details")?.open).toBe(false);
  data.connected = true;
  await render();
  await act(async () => button("Set up my machine").click());
  expect(data.mutation).toHaveBeenCalledWith("daytonaSetup:request", {});
  data.setup = { state: "running", message: "Installing Softbox…" };
  await render();
  expect(button("Setting up your machine…").disabled).toBe(true);
  expect(container.textContent).toContain("Installing Softbox…");
  data.setup = { state: "error", message: "Check your Daytona quota." };
  await render();
  await act(async () => button("Retry machine setup").click());
  expect(data.mutation).toHaveBeenCalledTimes(2);
});
it("offers automatic VPS setup without a Daytona key and keeps manual pairing collapsed", async () => {
  await render();
  await act(async () => {
    const select = container.querySelector("select")!;
    select.value = "vps";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect([...container.querySelectorAll("details")].every((d) => !d.open)).toBe(
    true,
  );
  expect(container.textContent).toContain("Server IP address");
  expect(button("Connect VPS").disabled).toBe(false);
  expect(button("Approve pairing").disabled).toBe(false);
  expect(button("Set up my machine")).toBeUndefined();
});
it("restores VPS setup progress after reopening Settings and blocks concurrent Daytona setup", async () => {
  data.vpsSetup = { state: "running", message: "Installing Softbox…" };
  await render();
  expect(container.querySelector("select")?.value).toBe("vps");
  expect(container.querySelector("select")?.disabled).toBe(true);
  expect(container.textContent).toContain("Installing Softbox…");
  expect(button("Connect VPS")).toBeUndefined();
  await act(async () => button("Stop setup").click());
  expect(data.mutation).toHaveBeenCalledWith("vpsSetup:cancel", {});
});
