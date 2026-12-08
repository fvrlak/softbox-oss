import { useCallback, useEffect, useRef, useState } from "react";
import {
  performanceResponseSchema,
  type PerformanceResponse,
  type PerformanceSample,
} from "@shared/performance";

export function usePerformance(active: boolean) {
  const [data, setData] = useState<PerformanceResponse | null>(null);
  const [history, setHistory] = useState<PerformanceSample[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const enabled = useRef(false);
  const unsupported = useRef(false);
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!enabled.current || unsupported.current || document.hidden || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const response = await fetch("/__softbox/performance", {
        cache: "no-store",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(12000),
        ]),
      });
      const body = await response.json().catch(() => null);
      if (response.status === 501 && !controller.signal.aborted) unsupported.current = true;
      if (!response.ok)
        throw new Error(body?.error || "Could not read machine performance.");
      const result = performanceResponseSchema.safeParse(body);
      if (!result.success)
        throw new Error(
          "This runtime did not return valid performance readings.",
        );
      if (controller.signal.aborted) return;
      setData(result.data);
      setError(null);
      const next = result.data.sample;
      setHistory((previous) => {
        const timestamp = Date.parse(next.sampledAt);
        const last = previous.at(-1);
        if (last && timestamp <= Date.parse(last.sampledAt)) return previous;
        return [
          ...previous.filter(
            (sample) => timestamp - Date.parse(sample.sampledAt) <= 300000,
          ),
          next,
        ].slice(-61);
      });
    } catch (error) {
      if (!controller.signal.aborted)
        setError(
          error instanceof Error
            ? error.message
            : "Could not read machine performance.",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }, []);
  useEffect(() => {
    enabled.current = active;
    if (!active) return;
    unsupported.current = false;
    const cancel = () => {
      request.current?.abort();
      request.current = null;
      setPending(false);
    };
    const visibility = () => {
      if (document.hidden) cancel();
      else void refresh();
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      enabled.current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      cancel();
    };
  }, [active, refresh]);
  return { data, history, error, pending, refresh, unsupported: unsupported.current };
}
