import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { RunnerUpdates } from "./RunnerUpdates";
import { request } from "./hostedRequest";
vi.mock("./hostedRequest", () => ({ request: vi.fn() }));
const backend = vi.hoisted(() => ({ data: {} as any, mutation: vi.fn() }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: backend.mutation }),
  useQuery: () => backend.data,
}));
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  backend.data = {
    supported: true,
    available: { id: "new", version: "7.0.1", notes: "New release" },
    status: { state: "available" },
    request: null,
    releases: [
      { id: "new", version: "7.0.1", notes: "New release" },
      { id: "old", version: "7.0.0", notes: "Prior release" },
    ],
  };
  backend.mutation.mockReset().mockResolvedValue(undefined);
  vi.mocked(request).mockReset().mockResolvedValue({ accepted: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
});
async function render(runnerVersion = "7.0.0") {
  await act(() =>
    root.render(
      createElement(RunnerUpdates, {
        machineId: "machine",
        runnerVersion,
      }),
    ),
  );
}
it.each([
  ["Update and restart", "now"],
  ["Install on next restart", "next-restart"],
  ["Later", "later"],
])("saves %s without submitting an app edit", async (label, choice) => {
  await render();
  const button = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === label,
  )!;
  await act(() => button.click());
  expect(backend.mutation).toHaveBeenCalledExactlyOnceWith(
    "runnerUpdates:choose",
    { machineId: "machine", releaseId: "new", choice },
  );
});
it("shows persisted choice and recovery, disabling controls during activation", async () => {
  backend.data.status = {
    state: "updating",
    message: "Restoring the previous runner.",
  };
  backend.data.request = { choice: "next-restart", releaseId: "new" };
  await render();
  expect(container.textContent).toContain("Installed runner: 7.0.0");
  expect(container.textContent).toContain("Restoring the previous runner");
  expect(container.textContent).toContain("Restoring the previous runner.");
  expect(
    Array.from(container.querySelectorAll("button")).every(
      (button) => button.disabled,
    ),
  ).toBe(true);
});
it("shows the installed version and keeps release notes collapsed below actions", async () => {
  await render();
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Installed runner: 7.0.0",
  );
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Update available",
  );
  const notes = container.querySelector("details")!;
  expect(notes.open).toBe(false);
  expect(notes.textContent).toContain("New release");
  expect(
    container.querySelector("button")!.compareDocumentPosition(notes) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
it("acknowledges a saved update while the subscription and controller catch up", async () => {
  await render();
  await act(async () => container.querySelector("button")!.click());
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Update requested",
  );
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Waiting for the runner to prepare 7.0.1",
  );
  expect(container.querySelector("button")!.disabled).toBe(true);

  backend.data.request = { releaseId: "new", choice: "now", revision: 1 };
  backend.data.status = {
    state: "current",
    revision: 0,
    message: "Runner updated.",
  };
  await render();
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Update requested",
  );
  expect(container.querySelector('[role="status"]')?.textContent).not.toContain(
    "Runner updated.",
  );
});
it("explains an existing runner blocked by open native Codex sessions", async () => {
  backend.data.request = { releaseId: "new", choice: "now", revision: 4 };
  backend.data.status = {
    state: "updating",
    revision: 4,
    message: "Waiting for active work to finish before restarting the runner.",
  };
  await render();
  const status = container.querySelector('[role="status"]')!;
  expect(status.textContent).toContain("Installed runner: 7.0.0");
  expect(status.textContent).toContain(
    "The restart to 7.0.1 has not happened yet.",
  );
  expect(status.textContent).toContain("interrupts their running work");
  expect(container.querySelector("button")!.textContent).toBe(
    "Force quit native chats and update",
  );
  expect(container.querySelector("select")!.disabled).toBe(true);
});
it("closes every Codex chat for the pending update in one action and prevents duplicate requests", async () => {
  backend.data.request = { releaseId: "new", choice: "now", revision: 4 };
  backend.data.status = { state: "updating", revision: 4, message: "Waiting for active work to finish before restarting the runner." };
  let finish!: () => void;
  vi.mocked(request).mockImplementation(() => new Promise(resolve => { finish = () => resolve({ accepted: true }); }));
  await render();
  const button = container.querySelector("button")!;
  await act(() => { button.click(); button.click(); });
  expect(button.disabled).toBe(true);
  expect(button.textContent).toBe("Closing native chats…");
  expect(request).toHaveBeenCalledExactlyOnceWith("/__softbox/quit-codex-for-update", "POST", { revision: 4 });
  await act(() => finish());
  expect(button.textContent).toBe("Chats closed. Waiting for restart…");
  expect(backend.mutation).not.toHaveBeenCalled();
});
it("shows a failed force quit and lets the owner retry", async () => {
  backend.data.request = { releaseId: "new", choice: "now", revision: 4 };
  backend.data.status = { state: "updating", revision: 4, message: "Waiting for active work to finish before restarting the runner." };
  vi.mocked(request).mockRejectedValueOnce(new Error("Machine reconnecting. Retry."));
  await render();
  await act(() => container.querySelector("button")!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Machine reconnecting. Retry.");
  expect(container.querySelector("button")!.disabled).toBe(false);
  await act(() => container.querySelector("button")!.click());
  expect(container.querySelector("button")!.disabled).toBe(true);
});
it("replaces waiting feedback with the newly installed version when activation completes", async () => {
  backend.data.request = { releaseId: "new", choice: "now", revision: 4 };
  backend.data.status = {
    state: "updating",
    revision: 4,
    message: "Waiting for active work to finish before restarting the runner.",
  };
  await render();
  backend.data.status = {
    state: "current",
    revision: 4,
    message: "Runner updated. Existing apps and data were preserved.",
  };
  backend.data.available = null;
  await render("7.0.1");
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Installed runner: 7.0.1",
  );
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Updated to 7.0.1.",
  );
  expect(container.querySelector('[role="status"]')?.textContent).not.toContain(
    "/quit",
  );
  expect(container.querySelector("button")!.textContent).toBe("Installed");
});
it("keeps failed updates visible and allows retrying", async () => {
  backend.data.request = { releaseId: "new", choice: "now", revision: 4 };
  backend.data.status = {
    state: "failed",
    revision: 4,
    message:
      "Active work did not finish within ten minutes. It was left running; choose Update and restart to retry.",
  };
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Update failed",
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Active work did not finish within ten minutes.",
  );
  expect(container.querySelector("button")!.disabled).toBe(false);
});
it("requires controller capability and shows failed choice persistence", async () => {
  backend.data.supported = false;
  await render();
  expect(
    Array.from(container.querySelectorAll("button")).every(
      (button) => button.disabled,
    ),
  ).toBe(true);
  backend.data.supported = true;
  backend.mutation.mockRejectedValue(new Error("Machine access denied."));
  await render();
  await act(() => container.querySelector("button")!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Machine access denied.",
  );
});

it("retries a timed-out update and closes chats only when that exact new revision is ready", async () => {
  backend.data.request={releaseId:"new",choice:"now",revision:4};
  backend.data.status={state:"failed",revision:4,message:"Active work did not finish within ten minutes. It was left running; choose Update and restart to retry."};
  backend.mutation.mockResolvedValueOnce({revision:5});
  await render();
  const button=container.querySelector("button")!;
  expect(button.textContent).toBe("Force quit native chats and update");
  await act(()=>{button.click();button.click()});
  expect(backend.mutation).toHaveBeenCalledExactlyOnceWith("runnerUpdates:choose",{machineId:"machine",releaseId:"new",choice:"now"});
  expect(request).not.toHaveBeenCalled();
  backend.data.request={releaseId:"new",choice:"now",revision:5};
  backend.data.status={state:"updating",revision:5,message:"Waiting for active work to finish before restarting the runner."};
  await render();
  expect(request).toHaveBeenCalledExactlyOnceWith("/__softbox/quit-codex-for-update","POST",{revision:5});
});

it("cancels a retry's pending force quit when the owner changes their update choice", async () => {
  backend.data.request={releaseId:"new",choice:"now",revision:4};
  backend.data.status={state:"failed",revision:4,message:"Active work did not finish within ten minutes. It was left running; choose Update and restart to retry."};
  backend.mutation.mockResolvedValueOnce({revision:5});
  await render();await act(()=>container.querySelector("button")!.click());
  backend.data.request={releaseId:"new",choice:"later",revision:6};
  backend.data.status={state:"available",revision:6};
  await render();
  backend.data.request={releaseId:"new",choice:"now",revision:7};
  backend.data.status={state:"updating",revision:7,message:"Waiting for active work to finish before restarting the runner."};
  await render();
  expect(request).not.toHaveBeenCalled();
});
