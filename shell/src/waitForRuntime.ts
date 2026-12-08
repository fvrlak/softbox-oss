import { request } from "./hostedRequest";

function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 2000);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

// A runner can report ready just before its preview route reconnects. Keep the
// boot check pending for that short window; authorization errors still fail now.
export async function waitForRuntime(signal: AbortSignal) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 60_000);
  const combined = AbortSignal.any([signal, deadline.signal]);
  let lastError: unknown = new Error("Runtime unavailable. Retry startup.");
  try {
    try {
      while (!combined.aborted) {
        try {
          const result = await request("/healthz", "GET", undefined, combined);
          if (result.ready) return;
        } catch (error) {
          if (combined.aborted) break;
          lastError = error;
          const status = (error as { status?: number } | null)?.status;
          if (
            !(error instanceof TypeError) &&
            status !== 408 &&
            !(status && status >= 500)
          )
            throw error;
        }
        await delay(combined);
      }
    } catch (error) {
      if (!combined.aborted) throw error;
    }
    if (signal.aborted) throw signal.reason;
    throw lastError;
  } finally {
    clearTimeout(timer);
  }
}
