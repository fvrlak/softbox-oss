import { afterEach, expect, it, vi } from "vitest";
import { HostedRequestError, request } from "./hostedRequest";
afterEach(() => vi.unstubAllGlobals());
it.each([401, 403, 503])("preserves HTTP %s for the boot retry policy", async (status) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "Runtime reconnecting" }), { status })));
  await expect(request("/healthz")).rejects.toMatchObject({ status, message: "Runtime reconnecting" });
});
it("retains the status when a restarting proxy returns HTML", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>Unavailable</html>", { status: 502 })));
  await expect(request("/healthz")).rejects.toBeInstanceOf(HostedRequestError);
});
it("returns health and passes the cancellation signal to fetch", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('{"ready":true}'));
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  await expect(request("/healthz", "GET", undefined, signal)).resolves.toEqual({ ready: true });
  expect(fetch).toHaveBeenCalledWith("/healthz", expect.objectContaining({ signal }));
});
