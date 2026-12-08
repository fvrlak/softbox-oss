import { afterEach, expect, it, vi } from "vitest";
import { ArtifactTemporarilyUnavailable, fetchArtifact } from "./artifactFetch";
afterEach(() => vi.unstubAllGlobals());
it.each([502, 503, 504])(
  "treats HTTP %i as temporary and closes the response",
  async (status) => {
    const cancel = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ status, body: { cancel } }),
    );
    await expect(fetchArtifact("/artifacts/test")).rejects.toBeInstanceOf(
      ArtifactTemporarilyUnavailable,
    );
    expect(cancel).toHaveBeenCalledOnce();
  },
);
it.each([401, 403, 404, 500])(
  "leaves HTTP %i visible to normal validation",
  async (status) => {
    const response = { status, ok: false };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    expect(await fetchArtifact("/artifacts/test")).toBe(response);
  },
);
it("distinguishes a disconnected transport from an aborted request", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new DOMException("Aborted", "AbortError")),
  );
  await expect(fetchArtifact("/artifacts/test")).rejects.toBeInstanceOf(
    ArtifactTemporarilyUnavailable,
  );
  await expect(fetchArtifact("/artifacts/test")).rejects.toMatchObject({
    name: "AbortError",
  });
});
