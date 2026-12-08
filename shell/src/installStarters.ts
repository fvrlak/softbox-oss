import { request } from "./hostedRequest";
// A refresh may attach to an in-progress installation. Only the first request
// explicitly retries a failed attempt; polling does not hide persistent failures.
export async function installStarterApps(signal: AbortSignal) {
  let retry = true;
  const deadline = Date.now() + 180_000;
  while (!signal.aborted) {
    const result = await request(
      "/__softbox/install-starters",
      "POST",
      {
        retry,
      },
      AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    );
    retry = false;
    if (!result.ok)
      throw new Error(result.error || "Starter installation failed.");
    if (!result.pending) return;
    if (Date.now() > deadline)
      throw new Error(
        "Starter installation is taking longer than expected. Retry startup to check its progress.",
      );
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, 1000);
      signal.addEventListener("abort", done, { once: true });
    });
  }
  throw new Error("Startup cancelled");
}
