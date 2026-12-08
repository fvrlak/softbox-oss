import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useHarnessStatus } from "./useHarnessStatus";

const data = vi.hoisted(() => ({ status: undefined as any, select: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: () => data.status,
  useMutation: () => data.select,
}));
const saved = { harness: "codex", model: "gpt-6-astra", connectionRevision: 1 };
let root: Root, container: HTMLDivElement, now: number;
beforeEach(() => {
  vi.stubEnv("VITE_WORKOS_AUTH", "1");
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  now = Date.now();
  data.status = {
    machineId: "machine",
    heartbeatAt: now,
    execution: saved,
    connections: [{ ...saved, connectionRevision: 2, ready: true }],
  };
  data.select.mockReset().mockResolvedValue(true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
});
function View() {
  const { disabledReason } = useHarnessStatus(now);
  return createElement("p", null, disabledReason ?? "Chat ready");
}
async function render() {
  await act(async () =>
    root.render(createElement(StrictMode, null, createElement(View))),
  );
}
it("refreshes a saved model after reconnecting, then enables chat after the saved revision arrives", async () => {
  await render();
  expect(container.textContent).toContain("Connecting Codex");
  expect(container.textContent).not.toContain("Connect a harness");
  expect(data.select).toHaveBeenCalledExactlyOnceWith({
    machineId: "machine",
    execution: { ...saved, connectionRevision: 2 },
    expectedExecution: saved,
  });
  data.status = {
    ...data.status,
    heartbeatAt: now + 1000,
    connections: [...data.status.connections],
  };
  await render();
  expect(data.select).toHaveBeenCalledTimes(1);
  data.status = {
    ...data.status,
    execution: { ...saved, connectionRevision: 2 },
  };
  await render();
  expect(container.textContent).toBe("Chat ready");
});
it.each([
  {
    harness: "claude-code",
    model: "gpt-6-astra",
    connectionRevision: 2,
    ready: true,
  },
  { ...saved, connectionRevision: 2, ready: false },
  { ...saved, connectionRevision: 0, ready: true },
])(
  "does not replace a saved choice with an unavailable or different connection: %j",
  async (connection) => {
    data.status.connections = [connection];
    await render();
    expect(data.select).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Codex is disconnected");
  },
);
it("keeps native Codex available independently of the saved Settings model", async () => {
  data.status.connections = [
    { ...saved, model: "native-catalog-model", ready: true },
  ];
  await render();
  expect(container.textContent).toBe("Chat ready");
  expect(data.select).not.toHaveBeenCalled();
  data.status.connections = [
    {
      ...saved,
      model: "native-catalog-model",
      connectionRevision: 2,
      ready: true,
    },
  ];
  await render();
  expect(data.select).toHaveBeenCalledExactlyOnceWith({
    machineId: "machine",
    execution: {
      ...saved,
      model: "native-catalog-model",
      connectionRevision: 2,
    },
    expectedExecution: saved,
  });
});
it("activates connected Codex without a first model selection", async () => {
  data.status.execution = null;
  await render();
  expect(data.select).toHaveBeenCalledExactlyOnceWith({
    machineId: "machine",
    execution: { ...saved, connectionRevision: 2 },
    expectedExecution: null,
  });
  expect(container.textContent).toContain("Connecting Codex");
  data.status.execution = { ...saved, connectionRevision: 2 };
  await render();
  expect(container.textContent).toBe("Chat ready");
});
it("waits for authentication without asking for a Codex model", async () => {
  data.status.execution = null;
  data.status.connections = [];
  await render();
  expect(data.select).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Connect your coding tool");
});
it("checks machine freshness and disables chat when its heartbeat expires", async () => {
  data.status.execution = { ...saved, connectionRevision: 2 };
  await render();
  expect(container.textContent).toBe("Chat ready");
  now += 90_001;
  await render();
  expect(container.textContent).toContain("Machine offline");
  expect(data.select).not.toHaveBeenCalled();
});
it("reports a failed sync without repeatedly saving on every heartbeat", async () => {
  data.select.mockRejectedValue(new Error("Unavailable"));
  await render();
  expect(container.textContent).toContain("Could not sync your saved harness");
  data.status = {
    ...data.status,
    heartbeatAt: now + 1000,
    connections: [...data.status.connections],
  };
  await render();
  expect(data.select).toHaveBeenCalledTimes(1);
});
it("keeps local chat independent of hosted harness connections", async () => {
  vi.stubEnv("VITE_WORKOS_AUTH", "0");
  data.status = undefined;
  await render();
  expect(container.textContent).toBe("Chat ready");
  expect(data.select).not.toHaveBeenCalled();
});
