import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PowerScreen } from "./PowerScreen";
import { request } from "./hostedRequest";

const backend = vi.hoisted(() => ({
  loading: false,
  state: {
    status: "ready",
    provider: undefined as "daytona" | "vps" | undefined,
    lifecycle: undefined as string[] | undefined,
    operation: null as string | null,
    machineSpecs: null as {
      cpu: number;
      memoryGiB: number;
      diskGiB: number;
    } | null,
    powerLog: [] as {
      label: string;
      state: "running" | "ok" | "error";
      at: number;
      detail?: string;
    }[],
  },
  control: vi.fn(),
  convex: { query: vi.fn().mockImplementation(async (name: string) => name === "starters:status" ? { complete: true, records: [] } : []) },
}));
vi.mock("convex/react", () => ({
  useQuery: () => (backend.loading ? undefined : backend.state),
  useConvex: () => backend.convex,
  useMutation: () => backend.control,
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
  backend.state = {
    status: "ready",
    provider: undefined,
    lifecycle: undefined,
    operation: null,
    powerLog: [],
    machineSpecs: null,
  };
  backend.loading = false;
  backend.control.mockReset().mockResolvedValue({ accepted: true });
  vi.mocked(request).mockReset().mockResolvedValue({ ready: true });
  backend.convex.query.mockReset().mockImplementation(async (name: string) =>
    name === "starters:status" ? { complete: true, records: [] } : [],
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("lets an owner replace a rejected Daytona key from the halted boot screen", async () => {
  vi.stubEnv("VITE_WORKOS_AUTH", "1");
  vi.stubGlobal("FormData", window.FormData);
  backend.state.provider = "daytona";
  // First entry is still allowed to wake the machine once. The operation then
  // reports the same lookup failure as the staging incident.
  await render("starting");
  backend.state.powerLog = [{
    label: "Locate hosted machine", state: "error", at: 1,
    detail: "Invalid credentials",
  }];
  await render("error");
  expect(document.body.textContent).toContain("Daytona rejected your saved API key");
  const connections = [...document.querySelectorAll("button")].find(
    button => button.textContent === "Machine connections",
  )!;
  await act(async () => connections.click());
  const form = document.querySelector("#startup-machine-connections form")!;
  const input = form.querySelector("input")!;
  expect(input.type).toBe("password");
  input.value = "replacement-test-key";
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(request).toHaveBeenCalledWith("/api/connections", "POST", {
    provider: "daytona", key: "replacement-test-key",
  });
  expect(input.value).toBe("");
  expect(document.body.textContent).toContain("Saved.");
  const retry = [...document.querySelectorAll("button")].find(
    button => button.textContent === "Retry startup",
  )!;
  await act(async () => retry.click());
  expect(backend.control).toHaveBeenCalledExactlyOnceWith({ action: "start" });
  expect(document.querySelector("#startup-machine-connections")).toBeNull();
});

it("keeps rejected replacement keys on the recovery screen without starting the machine", async () => {
  vi.stubEnv("VITE_WORKOS_AUTH", "1");
  vi.stubGlobal("FormData", window.FormData);
  backend.state.provider = "daytona";
  await render("starting");
  await render("error");
  const connections = [...document.querySelectorAll("button")].find(
    button => button.textContent === "Machine connections",
  )!;
  await act(async () => connections.click());
  vi.mocked(request).mockRejectedValueOnce(new Error("This Daytona key cannot access your assigned sandbox."));
  const form = document.querySelector("#startup-machine-connections form")!;
  form.querySelector("input")!.value = "wrong-test-key";
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(document.body.textContent).toContain("cannot access your assigned sandbox");
  expect(backend.control).not.toHaveBeenCalled();
  expect(document.querySelector("#startup-machine-connections")).not.toBeNull();
});
async function render(status: string) {
  backend.state = {
    ...backend.state,
    status,
    operation: status === "stopping" ? "stop:1" : null,
  };
  await act(async () => root.render(createElement(PowerScreen)));
}
it("keeps booting through a temporary failure after runner restart", async () => {
  vi.useFakeTimers();
  vi.mocked(request).mockRejectedValueOnce(Object.assign(new Error("Reconnecting"), { status: 503 })).mockResolvedValue({ ready: true });
  await render("ready");
  expect(document.body.textContent).not.toContain("SYSTEM HALTED");
  expect(backend.convex.query).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(backend.convex.query).toHaveBeenCalledWith("apps:listApps", {});
  expect(document.body.textContent).not.toContain("SYSTEM HALTED");
});
it("only says it is safe to close after shutdown completes", async () => {
  await render("stopping");
  expect(document.body.textContent).toContain("shuts down.");
  expect(document.body.textContent).not.toContain("safe to close");
  expect(document.querySelector("button")).toBeNull();
  await render("stopped");
  expect(document.body.textContent).toContain(
    "It’s now safe to closeyour browser.",
  );
  expect(document.querySelector("button")?.textContent).toContain(
    "Turn on again",
  );
});
it("starts the machine and clears the screen when ready", async () => {
  await render("stopped");
  await act(async () => document.querySelector("button")!.click());
  expect(backend.control).toHaveBeenCalledWith({ action: "start" });
  await render("starting");
  expect(document.body.textContent).toContain("System boot");
  await render("ready");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it("keeps restart separate from the safe-to-close message", async () => {
  await render("restarting");
  expect(document.body.textContent).toContain("Warm restart");
  expect(document.body.textContent).not.toContain("safe to close");
});
it("allows another attempt when the start request fails", async () => {
  backend.control.mockRejectedValueOnce(new Error("network failure"));
  await render("stopped");
  await act(async () => document.querySelector("button")!.click());
  expect(document.body.textContent).toContain(
    "network failure",
  );
  expect(document.querySelector("button")!.disabled).toBe(false);
});

it("retains actual boot diagnostics on failure and offers retry", async () => {
  backend.state.powerLog = [
    { label: "Locate hosted machine", state: "ok", at: 1 },
    {
      label: "Start machine",
      state: "error",
      at: 2,
      detail: "Timed out waiting for machine to start.",
    },
  ];
  await render("error");
  expect(document.body.textContent).toContain("[FAIL]");
  expect(document.body.textContent).toContain(
    "Timed out waiting for machine to start.",
  );
  await act(async () => document.querySelector("button")!.click());
  expect(backend.control).toHaveBeenCalledWith({ action: "start" });
});
it("keeps a failed boot on screen without Settings or Back to workspace", async () => {
  await render("error");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect([...document.querySelectorAll("button")].map(button => button.textContent)).toEqual(["Retry startup"]);
});
it("opens the desktop after startup completes", async () => {
  const onReady = vi.fn();
  backend.state.status = "starting";
  await act(async () => root.render(createElement(PowerScreen, { onReady })));
  backend.state.status = "ready";
  await act(async () => root.render(createElement(PowerScreen, { onReady })));
  expect(onReady).toHaveBeenCalledOnce();
});

it("shows provider allocations above startup diagnostics without inventing specs", async () => {
  await render("starting");
  const specs = () =>
    document.querySelector('[aria-label="Machine specifications"]')!;
  expect(specs().textContent).toContain("Detecting...");
  expect(specs().textContent).not.toContain("vCPU");
  backend.state.machineSpecs = { cpu: 4, memoryGiB: 8, diskGiB: 30 };
  await render("starting");
  expect(specs().textContent).toContain("4 vCPU");
  expect(specs().textContent).toContain("8192 MiB");
  expect(specs().textContent).toContain("30 GiB");
  expect(specs().textContent).toContain("STARTING");
  expect(
    specs().compareDocumentPosition(document.querySelector('[role="log"]')!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  backend.state.machineSpecs = null;
  await render("error");
  expect(specs().textContent).toContain("Unavailable");
  expect(specs().textContent).not.toContain("Detecting...");
});

it("shows a local clock beneath the BIOS footer and updates it", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 8, 18, 13, 4, 5));
  await render("starting");
  const time = document.querySelector("footer time")!;
  expect(time.textContent).toBe("09/18/2026 13:04:05");
  expect(time.previousElementSibling?.textContent).toContain("SOFTBOX-PNP");
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(time.textContent).toBe("09/18/2026 13:04:06");
  await render("ready");
  expect(document.querySelector("footer time")).toBeNull();
});

it("shows an offline VPS recovery message without offering server power", async () => {
  Object.assign(backend.state, {
    provider: "vps",
    lifecycle: ["restart-runner"],
  });
  await render("offline");
  expect(document.body.textContent).toContain(
    "Start or reconnect your server and runner",
  );
  expect(
    [...document.querySelectorAll("button")].some((button) =>
      /Turn on|Retry startup/.test(button.textContent ?? ""),
    ),
  ).toBe(false);
  expect(backend.control).not.toHaveBeenCalled();
});

it("keeps the boot screen up when the routed runtime fails and retries that probe", async () => {
  const { request } = await import("./hostedRequest");
  vi.mocked(request).mockRejectedValueOnce(new Error("offline"));
  await render("ready");
  expect(document.body.textContent).toContain("Could not reach the runtime");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  const retry = [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Retry startup"),
  )!;
  await act(async () => retry.click());
  expect(backend.control).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("keeps an open desktop visible while a status refresh has no result yet", async () => {
  const { request } = await import("./hostedRequest");
  vi.mocked(request).mockClear();
  const onReady = vi.fn();
  const desktop = createElement("input", { defaultValue: "My draft" });
  const update = () =>
    act(async () => {
      root.render(createElement(PowerScreen, { onReady }, desktop));
    });
  await update();
  const input = container.querySelector("input")!;
  input.value = "An unfinished edit";
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  // A new checkedAt argument starts a new Convex subscription. Its first
  // result is undefined, even though the machine has not changed state.
  backend.loading = true;
  await update();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(container.querySelector("input")).toBe(input);
  expect(input.value).toBe("An unfinished edit");
  backend.loading = false;
  await update();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  expect(onReady).toHaveBeenCalledTimes(1);

  // Keeping the last snapshot during loading must not hide a real outage.
  backend.state.status = "offline";
  await update();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.body.textContent).toContain("OFFLINE");
});

it("retains a confirmed shutdown while the next status query is loading", async () => {
  await render("ready");
  await render("stopping");
  backend.loading = true;
  await render("stopping");
  expect(document.body.textContent).toContain("shuts down.");
  expect(document.body.textContent).not.toContain("Detecting system devices");
  backend.loading = false;
  await render("stopped");
  expect(document.body.textContent).toContain("safe to close");
});

it("holds the familiar boot screen through starter setup and reveals the desktop only after success", async () => {
 const {request}=await import("./hostedRequest");
 backend.convex.query.mockImplementation(async(name:string)=>name === "starters:status" ? {complete:false,records:[]} : []);
 let finish!: (value: any) => void;
 vi.mocked(request).mockImplementation(async(path:string)=>path === "/healthz" ? {ready:true} : new Promise(resolve=>{finish=resolve;}));
 await render("ready");
 expect(document.body.textContent).toContain("Installing starter apps");
 expect(document.body.textContent).toContain("Softbox Modular BIOS");
 await act(async()=>finish({ok:true,pending:false}));
 expect(document.querySelector('[role="dialog"]')).toBeNull();
 backend.convex.query.mockImplementation(async(name:string)=>name === "starters:status" ? {complete:true,records:[]} : []);
 vi.mocked(request).mockResolvedValue({ready:true});
});

it("offers retry when starter installation fails without marking the runtime check failed", async () => {
  const { request } = await import("./hostedRequest");
  backend.convex.query.mockImplementation(async (name: string) => name === "starters:status" ? { complete: false, records: [] } : []);
  vi.mocked(request).mockImplementation(async (path: string) => path === "/healthz" ? { ready: true } : { ok: false, error: "Storage full. Free disk space and retry." });
  await render("ready");
  expect(document.body.textContent).toContain("SYSTEM HALTED");
  expect(document.body.textContent).toContain("Storage full");
  const runtime = [...document.querySelectorAll(".power-bios__entry")].find(e => e.textContent?.includes("Checking runtime"));
  expect(runtime?.textContent).toContain("OK");
  const retry = [...document.querySelectorAll("button")].find(b => b.textContent === "Retry startup")!;
  expect(retry).toBeDefined();
  vi.mocked(request).mockImplementation(async (path: string) => path === "/healthz" ? { ready: true } : { ok: true, pending: false });
  await act(async () => retry.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  backend.convex.query.mockImplementation(async (name: string) => name === "starters:status" ? { complete: true, records: [] } : []);
  vi.mocked(request).mockResolvedValue({ ready: true });
});

it.each(["stopped", "offline", "unknown", "error"])(
  "automatically boots Daytona on a fresh visit when its state is %s",
  async (status) => {
    backend.state.provider = "daytona";
    backend.state.lifecycle = ["start", "stop", "restart"];
    backend.state.powerLog = [{ label: "Machine offline", state: "error", at: 0 }];
    let accept!: () => void;
    backend.control.mockImplementation(() => new Promise(resolve => {
      accept = () => resolve({ accepted: true });
    }));
    await render(status);
    expect(backend.control).toHaveBeenCalledExactlyOnceWith({ action: "start" });
    expect(document.body.textContent).toContain("Waking your machine...");
    expect(document.body.textContent).not.toContain("safe to close");
    expect(document.body.textContent).not.toContain("[FAIL]");
    expect(document.querySelector("button")).toBeNull();
    await render("starting");
    await act(async () => accept());
    await render("ready");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(backend.control).toHaveBeenCalledTimes(1);
  },
);

it("keeps deliberate shutdown off in this page and boots again on a new visit", async () => {
  backend.state.provider = "daytona";
  backend.state.lifecycle = ["start", "stop", "restart"];
  await render("ready");
  await render("stopping");
  await render("stopped");
  expect(document.body.textContent).toContain("safe to close");
  expect(backend.control).not.toHaveBeenCalled();
  await act(async () => document.querySelector("button")!.click());
  await render("starting");
  await render("ready");
  await render("stopping");
  await render("stopped");
  expect(document.body.textContent).toContain("safe to close");
  expect(backend.control).toHaveBeenCalledTimes(1);

  let accept!: () => void;
  backend.control.mockImplementation(() => new Promise(resolve => {
    accept = () => resolve({ accepted: true });
  }));
  await act(async () => root.render(createElement(PowerScreen, { key: "return-visit" })));
  expect(document.body.textContent).toContain("Waking your machine...");
  expect(document.body.textContent).not.toContain("safe to close");
  expect(backend.control).toHaveBeenCalledTimes(2);
  await act(async () => accept());
});

it("waits for an earlier shutdown before automatically booting a new visit", async () => {
  backend.state.provider = "daytona";
  backend.state.lifecycle = ["start", "stop", "restart"];
  await render("stopping");
  expect(document.body.textContent).toContain("Waiting for machine shutdown...");
  expect(backend.control).not.toHaveBeenCalled();
  backend.control.mockImplementation(async () => {
    backend.state.status = "starting";
    return { accepted: true };
  });
  await render("stopped");
  expect(backend.control).toHaveBeenCalledExactlyOnceWith({ action: "start" });
  expect(document.body.textContent).toContain("System boot");
});

it("wakes Daytona once when a fresh heartbeat hides a stopped runtime", async () => {
  backend.state.provider = "daytona";
  backend.state.lifecycle = ["start", "stop", "restart"];
  vi.mocked(request).mockRejectedValueOnce(new Error("Machine is offline. Start it from Power, then retry."));
  backend.control.mockImplementation(async () => {
    backend.state.status = "starting";
    return { accepted: true };
  });
  await render("ready");
  expect(backend.control).toHaveBeenCalledExactlyOnceWith({ action: "start" });
  expect(document.body.textContent).not.toContain("SYSTEM HALTED");
  await render("ready");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("offers retry after auto-start fails without repeatedly waking Daytona", async () => {
  backend.state.provider = "daytona";
  backend.state.lifecycle = ["start", "stop", "restart"];
  backend.control.mockRejectedValueOnce(new Error("Daytona quota exceeded"));
  await render("stopped");
  expect(document.body.textContent).toContain("Daytona quota exceeded");
  expect(document.body.textContent).toContain("SYSTEM HALTED");
  await render("stopped");
  expect(backend.control).toHaveBeenCalledTimes(1);
  expect(document.querySelector("button")?.textContent).toBe("Retry startup");
  await act(async () => document.querySelector("button")!.click());
  expect(backend.control).toHaveBeenCalledTimes(2);
});

it("does not auto-start Daytona without a connected infrastructure key", async () => {
  backend.state.provider = "daytona";
  backend.state.lifecycle = [];
  await render("offline");
  expect(backend.control).not.toHaveBeenCalled();
});

it("waits until a fresh page is visible before waking Daytona", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  backend.state.provider = "daytona";
  backend.state.lifecycle = ["start", "stop", "restart"];
  await render("stopped");
  expect(backend.control).not.toHaveBeenCalled();
  backend.control.mockImplementation(async () => {
    backend.state.status = "starting";
    return { accepted: true };
  });
  hidden.mockReturnValue(false);
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(backend.control).toHaveBeenCalledExactlyOnceWith({ action: "start" });
});

it("does not duplicate auto-start during StrictMode effect replay", async () => {
  backend.state.provider = "daytona";
  backend.state.lifecycle = ["start", "stop", "restart"];
  backend.state.status = "stopped";
  backend.control.mockImplementation(async () => {
    backend.state.status = "starting";
    return { accepted: true };
  });
  await act(async () => root.render(createElement(StrictMode, {}, createElement(PowerScreen))));
  expect(backend.control).toHaveBeenCalledExactlyOnceWith({ action: "start" });
});

it("keeps booting through a delayed heartbeat after Daytona starts", async () => {
  backend.state.provider = "daytona";
  backend.state.lifecycle = ["start", "stop", "restart"];
  backend.control.mockImplementation(async () => {
    backend.state.status = "starting";
    return { accepted: true };
  });
  await render("stopped");
  await render("offline");
  expect(document.body.textContent).toContain("Waiting for machine connection...");
  expect(document.body.textContent).not.toContain("[FAIL]");
  expect(document.querySelector("button")).toBeNull();
  await render("ready");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(backend.control).toHaveBeenCalledTimes(1);
});

it("offers retry if the runner never connects after a start request", async () => {
  vi.useFakeTimers();
  backend.state.provider = "daytona";
  backend.state.lifecycle = ["start", "stop", "restart"];
  backend.control.mockImplementation(async () => {
    backend.state.status = "starting";
    return { accepted: true };
  });
  await render("stopped");
  await render("offline");
  await act(async () => vi.advanceTimersByTime(90000));
  expect(document.body.textContent).toContain("The machine has not connected to Softbox");
  expect(document.querySelector("button")?.textContent).toBe("Retry startup");
  expect(backend.control).toHaveBeenCalledTimes(1);
});
