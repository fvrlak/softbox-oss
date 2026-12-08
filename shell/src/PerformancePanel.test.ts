import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { PerformancePanel } from "./PerformancePanel";
let root: Root,
  container: HTMLDivElement,
  hidden = false;
const request = vi.fn();
const sample = {
  sampledAt: "2026-09-18T04:00:00.000Z",
  cpuPercent: 73,
  cpuCores: 2,
  memoryUsed: 2 * 1024 ** 3,
  memoryTotal: 4 * 1024 ** 3,
  memoryCache: 1024 ** 2,
  diskUsed: 3 * 1024 ** 3,
  diskTotal: 10 * 1024 ** 3,
};
const response = () => ({
  ok: true,
  json: async () => ({ sample, jobs: [], jobsTruncated: false }),
});
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(sample.sampledAt));
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  request.mockReset().mockImplementation(response);
  vi.stubGlobal("fetch", request);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function render(active = true) {
  await act(async () =>
    root.render(createElement(PerformancePanel, { active })),
  );
}
it("shows sandbox usage and polls only while the panel and browser tab are visible", async () => {
  await render(false);
  expect(request).not.toHaveBeenCalled();
  await render();
  expect(request).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("73%");
  expect(container.textContent).toContain("2 allocated vCPU");
  expect(container.textContent).toContain("2.0 GiB / 4.0 GiB");
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(request).toHaveBeenCalledTimes(2);
  hidden = true;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(request).toHaveBeenCalledTimes(2);
  hidden = false;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(request).toHaveBeenCalledTimes(3);
  await render(false);
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(request).toHaveBeenCalledTimes(3);
});
it("cancels pending reads when closed, ignores late results, and never overlaps requests", async () => {
  let resolve!: (value: unknown) => void;
  request.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await render();
  const signal = request.mock.calls[0][1].signal;
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(request).toHaveBeenCalledTimes(1);
  await render(false);
  expect(signal.aborted).toBe(true);
  await act(async () => resolve(response()));
  expect(container.textContent).not.toContain("73%");
});
it("labels stale readings after an error and does not add repeated samples to the graph", async () => {
  await render();
  const chart = container.querySelector('svg[role="img"] path')!;
  const path = chart.getAttribute("d")!;
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(chart.getAttribute("d")!.match(/M/g)).toHaveLength(1);
  expect(chart.getAttribute("d")!).not.toContain("L");
  expect(path).toContain("M");
  request.mockResolvedValue({
    ok: false,
    json: async () => ({ error: "Workspace stopped." }),
  });
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Showing the last successful reading",
  );
  expect(container.textContent).toContain("73%");
});
it("refuses malformed data instead of displaying invented zero usage", async () => {
  request.mockResolvedValue({
    ok: true,
    json: async () => ({ sample: {}, jobs: [] }),
  });
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "valid performance readings",
  );
  expect(container.querySelector('svg[role="img"]')).toBeNull();
});
it("stops polling an unsupported machine and retries when reopened", async () => {
  request.mockResolvedValue({
    ok: false,
    status: 501,
    json: async () => ({ error: "Live performance metrics are not supported on VPS machines." }),
  });
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("not supported on VPS");
  expect((container.querySelector('[aria-label="Refresh performance"]') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(request).toHaveBeenCalledTimes(1);
  await render(false);
  request.mockImplementation(response);
  await render(true);
  expect(request).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("73%");
});
