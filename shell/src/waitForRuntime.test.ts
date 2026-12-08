import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { request } from "./hostedRequest";
import { waitForRuntime } from "./waitForRuntime";
vi.mock("./hostedRequest", () => ({ request: vi.fn() }));
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(request).mockReset();
});
afterEach(() => vi.useRealTimers());

it("waits through a restart's temporary failures and becomes ready", async () => {
  vi.mocked(request)
    .mockRejectedValueOnce(
      Object.assign(new Error("Reconnecting"), { status: 503 }),
    )
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce({ ready: false })
    .mockResolvedValueOnce({ ready: true });
  const done = waitForRuntime(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(6000);
  await expect(done).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});
it.each([401, 403, 409, 429])(
  "fails immediately on HTTP %s",
  async (status) => {
    const error = Object.assign(new Error("Access denied"), { status });
    vi.mocked(request).mockRejectedValue(error);
    await expect(waitForRuntime(new AbortController().signal)).rejects.toBe(
      error,
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);
it("stops retrying after one minute and exposes the failure", async () => {
  const error = Object.assign(new Error("Still offline"), { status: 503 });
  vi.mocked(request).mockRejectedValue(error);
  const done = expect(
    waitForRuntime(new AbortController().signal),
  ).rejects.toBe(error);
  await vi.advanceTimersByTimeAsync(60_000);
  await done;
  expect(request).toHaveBeenCalledTimes(30);
  expect(vi.getTimerCount()).toBe(0);
});
it("cancels a pending retry when the screen is left", async () => {
  vi.mocked(request).mockResolvedValue({ ready: false });
  const abort = new AbortController();
  const done = expect(waitForRuntime(abort.signal)).rejects.toHaveProperty(
    "name",
    "AbortError",
  );
  await vi.advanceTimersByTimeAsync(0);
  abort.abort();
  await done;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
