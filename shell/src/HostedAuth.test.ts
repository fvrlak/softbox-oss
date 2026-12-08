import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConvexReactClient } from "convex/react";
import { HostedAuth } from "./HostedAuth";

const backend = vi.hoisted(() => ({
  auth: { isLoading: false, isAuthenticated: true },
  connections: {
    onboardingRequired: false,
    daytona: true,
    machineProvider: "daytona" as string | null,
    workspace: { workspaceId: "workspace" } as { workspaceId: string } | null,
  },
  machine: { status: "ready", operation: null, powerLog: [] } as
    | { status: string; operation: string | null; powerLog: []; provider?: "daytona" | "vps"; lifecycle?: string[] }
    | undefined,
  control: vi.fn(),
  credential: null as any,
  setup: null as { state: string; message: string } | null,
  vpsSetup: null as { state: string; message: string } | null,
  convex: { mutation: vi.fn(), query: vi.fn().mockImplementation(async (name: string) => name === "starters:status" ? { complete: true, records: [] } : []) },
}));
vi.mock("convex/react", () => ({
  ConvexProviderWithAuth: ({ children }: { children: ReactNode }) => children,
  useConvexAuth: () => backend.auth,
  useConvex: () => backend.convex,
  useQuery: (ref: unknown, args: unknown) =>
    args === "skip"
      ? undefined
      : ref === "connections:status"
        ? backend.connections
        : ref === "daytonaSetup:status"
          ? backend.setup
          : ref === "vpsSetup:status"
            ? backend.vpsSetup
            : ref === "credentialSetup:status" ? backend.credential : backend.machine,
  useMutation: () => backend.control,
}));
vi.mock("./ConnectionSettings", () => ({
  ConnectionSettings: () => createElement("p", {}, "Connection settings form"),
}));

vi.mock("./MachineSettings", () => ({
  MachineSettings: () => createElement("p", {}, "Machine settings form"),
}));
vi.mock("./hostedRequest", () => ({
  request: vi.fn().mockResolvedValue({ ready: true }),
}));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  backend.auth = { isLoading: false, isAuthenticated: true };
  backend.connections = {
    onboardingRequired: false,
    daytona: true,
    machineProvider: "daytona" as string | null,
    workspace: { workspaceId: "workspace" },
  };
  backend.machine = { status: "ready", operation: null, powerLog: [] };
  backend.setup = null;
  backend.vpsSetup = null;
  backend.credential = null;
  backend.convex.mutation.mockReset().mockImplementation(async (name: string) => {
    if (name === "onboarding:complete") backend.connections.onboardingRequired = false;
  });
  backend.control.mockReset().mockResolvedValue({ accepted: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render() {
  await act(async () =>
    root.render(
      createElement(HostedAuth, {
        client: {} as ConvexReactClient,
        children: createElement("main", {}, "Workspace desktop"),
      }),
    ),
  );
}
function button(label: string) {
  return [...document.querySelectorAll("button")].find(
    (el) => el.textContent === label,
  )!;
}

it("opens a ready desktop immediately without another start request", async () => {
  await render();
  expect(document.body.textContent).toContain("Workspace desktop");
  expect(document.body.textContent).not.toContain("Open desktop");
  expect(document.body.textContent).not.toContain("Start workspace");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(backend.control).not.toHaveBeenCalled();
});

it("covers the desktop while status loads and during boot, then reveals it when ready", async () => {
  backend.machine = undefined;
  await render();
  expect(document.body.textContent).not.toContain("Workspace desktop");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Softbox Modular BIOS",
  );
  backend.machine = { status: "starting", operation: "start:1", powerLog: [] };
  await render();
  expect(document.body.textContent).not.toContain("Workspace desktop");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "System boot",
  );
  backend.machine = { status: "ready", operation: null, powerLog: [] };
  await render();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.body.textContent).toContain("Workspace desktop");
});

it("automatically boots a stopped Daytona machine on a fresh visit", async () => {
  backend.machine!.status = "stopped";
  backend.machine!.provider = "daytona";
  backend.machine!.lifecycle = ["start", "stop", "restart"];
  backend.control.mockImplementation(async () => {
    backend.machine!.status = "starting";
    backend.machine!.operation = "start:1";
    return { accepted: true };
  });
  await render();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "System boot",
  );
  expect(backend.control).toHaveBeenCalledExactlyOnceWith({ action: "start" });
});

it("shows system update progress on a fresh visit during deployment", async () => {
  backend.machine!.status = "deploying";
  backend.machine!.operation = "deploy:1";
  await render();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Installing system update...",
  );
  expect(document.body.textContent).not.toContain("Workspace desktop");
  expect(backend.control).not.toHaveBeenCalled();
  backend.machine = { status: "ready", operation: null, powerLog: [] };
  await render();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.body.textContent).toContain("Workspace desktop");
});

it("offers a start action for a machine whose state is unknown", async () => {
  backend.machine!.status = "unknown";
  await render();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Machine state unavailable",
  );
  await act(async () => button("Turn on").click());
  expect(backend.control).toHaveBeenCalledWith({ action: "start" });
});

it("keeps a failed startup on the boot screen without Settings or workspace shortcuts", async () => {
  backend.machine!.status = "error";
  await render();
  expect(button("Settings")).toBeUndefined();
  expect(button("Back to workspace")).toBeUndefined();
  expect(document.body.textContent).not.toContain("Workspace desktop");
  expect(button("Retry startup")).toBeDefined();
});

it.each(["connection", "workspace"])(
  "offers setup in the shared BIOS design when missing a %s",
  async (missing) => {
    if (missing === "connection") backend.connections.machineProvider = null;
    else backend.connections.workspace = null;
    await render();
    expect(document.body.textContent).toContain("Softbox Modular BIOS");
    expect(document.body.textContent).not.toContain("Workspace desktop");
    expect(document.body.textContent).toContain(
      "Softbox needs a machine to run your apps and store your files.",
    );
    expect(document.querySelectorAll("button")).toHaveLength(1);
    expect(button("Settings")).toBeUndefined();
    expect(document.body.textContent).not.toContain("Mini CRM");
    expect(document.body.textContent).not.toContain("fictional sample data");
    await act(async () => button("Set up machine").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Set up Softbox",
    );
    expect(document.body.textContent).toContain("Connect a machine");
    expect(document.body.textContent).toContain("Machine setup is required.");
    expect(backend.control).not.toHaveBeenCalled();
  },
);

it.each(["daytona", "vps"])("keeps %s provisioning progress visible with a single setup action", async (provider) => {
  backend.connections.machineProvider = null;
  const progress = { state: "running", message: "Installing your machine..." };
  if (provider === "daytona") backend.setup = progress;
  else backend.vpsSetup = progress;
  await render();
  expect(document.querySelector('[role="status"]')?.textContent).toBe(progress.message);
  expect(document.querySelectorAll("button")).toHaveLength(1);
  await act(async () => button("View setup").click());
  expect(document.body.textContent).toContain("Setting up machine…");
  expect(backend.control).not.toHaveBeenCalled();
});

it("uses the same BIOS frame while authenticating and signing in", async () => {
  backend.auth = { isLoading: true, isAuthenticated: false };
  await render();
  expect(document.body.textContent).toContain("Checking session...");
  expect(document.body.textContent).toContain("Softbox Modular BIOS");
  backend.auth.isLoading = false;
  await render();
  expect(document.querySelector("a")?.getAttribute("href")).toBe("/auth/login");
  expect(document.body.textContent).not.toContain("Workspace desktop");
});

it("opens a paired VPS without a Daytona infrastructure connection", async () => {
  backend.connections.daytona = false;
  backend.connections.machineProvider = "vps";
  await render();
  expect(document.body.textContent).toContain("Workspace desktop");
  expect(backend.control).not.toHaveBeenCalled();
});

it("keeps a new user in setup after the machine connects until the harness step is completed or skipped", async () => {
  backend.connections.onboardingRequired = true;
  backend.credential = { ready: true, heartbeatAt: Date.now(), machineId: "machine", publicKey: "{}", connections: [], execution: null };
  await render();
  expect(document.body.textContent).not.toContain("Workspace desktop");
  await act(async () => button("Continue setup").click());
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("AI harness");
  await act(async () => button("Set up later").click());
  expect(backend.convex.mutation).toHaveBeenCalledWith("onboarding:complete", { skipHarness: true });
  expect(document.body.textContent).toContain("Workspace desktop");
});
