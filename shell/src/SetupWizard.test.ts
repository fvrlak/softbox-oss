import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { SetupWizard } from "./SetupWizard";
const data = vi.hoisted(() => ({
  connection: {
    daytona: false,
    workspace: null as null | { workspaceId: string },
  },
  machine: null as any,
  daytona: null as any,
  vps: null as any,
  mutation: vi.fn(),
  request: vi.fn(),
  close: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: data.mutation }),
  useQuery: (name: string, args: unknown) =>
    args === "skip"
      ? undefined
      : name === "credentialSetup:status"
        ? data.machine
        : name === "daytonaSetup:status"
          ? data.daytona
          : data.vps,
}));
vi.mock("./hostedRequest", () => ({ request: data.request }));
vi.mock("./HarnessConnection", () => ({
  HarnessConnection: ({ consumer, formId, onConnected }: any) =>
    createElement(
      "form",
      {
        id: formId,
        onSubmit: (event: any) => {
          event.preventDefault();
          void onConnected();
        },
      },
      createElement(
        "label",
        {},
        `${consumer} API key`,
        createElement("input", { type: "password" }),
      ),
    ),
}));
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  data.connection = { daytona: false, workspace: null };
  data.machine = data.daytona = data.vps = null;
  data.mutation.mockReset().mockResolvedValue({ accepted: true });
  data.request.mockReset().mockResolvedValue({ ok: true });
  data.close.mockReset();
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
      createElement(SetupWizard, {
        open: true,
        onOpenChange: data.close,
        connection: data.connection,
      }),
    ),
  );
}
function button(label: string) {
  return [...document.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  )!;
}
function tabs() {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
}
function ready() {
  data.connection.workspace = { workspaceId: "workspace" };
  data.machine = {
    ready: true,
    heartbeatAt: Date.now(),
    machineId: "machine",
    connections: [],
    execution: null,
  };
}
async function enterKey(value: string) {
  const input = document.querySelector<HTMLInputElement>(
    'input[type="password"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
it("locks step 2 and offers no machine skip or duplicate settings controls", async () => {
  await render();
  expect(tabs()[1].disabled).toBe(true);
  expect(button("Set up later")).toBeUndefined();
  expect(button("Validate and save")).toBeUndefined();
  expect(button("Sign out")).toBeUndefined();
  expect(document.querySelectorAll("form")).toHaveLength(1);
  expect(button("Set up & continue").getAttribute("form")).toBe(
    document.querySelector("form")!.id,
  );
});
it("validates the Daytona key before provisioning and clears the input immediately", async () => {
  await render();
  await enterKey("private-key");
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(data.request).toHaveBeenCalledWith("/api/connections", "POST", {
    provider: "daytona",
    key: "private-key",
  });
  expect(data.mutation).toHaveBeenCalledWith("daytonaSetup:request", {});
  expect(
    (document.querySelector('input[type="password"]') as HTMLInputElement)
      .value,
  ).toBe("");
  expect(tabs()[1].disabled).toBe(true);
});
it("keeps failed key validation on step 1 without starting provisioning", async () => {
  data.request.mockRejectedValueOnce(new Error("Daytona rejected this key"));
  await render();
  await enterKey("bad-key");
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(data.mutation).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "rejected",
  );
  expect(tabs()[1].disabled).toBe(true);
});
it("waits for provisioning, advances when ready, and supports Back and Next", async () => {
  ready();
  data.daytona = { state: "running", message: "Installing..." };
  await render();
  expect(tabs()[1].disabled).toBe(true);
  data.daytona = { state: "ready", message: "Ready" };
  await render();
  expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
  expect(document.body.textContent).toContain("change their code");
  await act(async () => button("Back").click());
  expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
  await act(async () => button("Next").click());
  expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
  await act(async () => button("Set up later").click());
  expect(data.mutation).toHaveBeenCalledWith("onboarding:complete", {
    skipHarness: true,
  });
  expect(data.close).toHaveBeenCalledWith(false);
});
it("supports keyboard tab navigation and completes after connecting the chosen harness", async () => {
  ready();
  await render();
  await act(async () =>
    tabs()[1].dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    ),
  );
  expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
  await act(async () => button("Next").click());
  await act(async () => button("Claude Code").click());
  expect(document.querySelector("label")?.textContent).toContain(
    "claude-code API key",
  );
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(data.mutation).toHaveBeenCalledWith("onboarding:complete", {
    skipHarness: false,
  });
});
it("keeps VPS setup in step 1 with the same footer submit action", async () => {
  await render();
  await act(async () => button("VPS").click());
  expect(document.body.textContent).toContain("Server IP address");
  expect(document.body.textContent).not.toContain("Daytona API key");
  expect(button("Connect VPS")).toBeUndefined();
  expect(button("Set up & continue").getAttribute("form")).toBe(
    document.querySelector("form")!.id,
  );
  expect(tabs()[1].disabled).toBe(true);
});

it("resumes a reported harness connection without asking for the saved key again", async () => {
  ready();
  data.machine.connections = [
    {
      harness: "claude-code",
      model: "sonnet",
      connectionRevision: 2,
      ready: true,
    },
  ];
  await render();
  expect(button("Claude Code").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("Finish").click());
  expect(data.mutation).toHaveBeenCalledWith("machines:selectExecution", {
    machineId: "machine",
    execution: {
      harness: "claude-code",
      model: "sonnet",
      connectionRevision: 2,
    },
  });
  expect(data.mutation).toHaveBeenCalledWith("onboarding:complete", {
    skipHarness: false,
  });
});

it("starts an offline paired Daytona machine instead of provisioning another one", async () => {
  ready();
  data.connection.daytona = true;
  data.machine = {
    ...data.machine,
    ready: false,
    provider: "daytona",
    publicKey: "public-key",
    heartbeatAt: Date.now() - 120000,
  };
  await render();
  expect(button("Start machine")).toBeDefined();
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(data.mutation).toHaveBeenCalledWith("workspaceControl:request", {
    action: "start",
  });
  expect(data.mutation).not.toHaveBeenCalledWith("daytonaSetup:request", {});
  expect(tabs()[1].disabled).toBe(true);
});
