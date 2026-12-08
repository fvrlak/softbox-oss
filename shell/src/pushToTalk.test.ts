import { afterEach, expect, it, vi } from "vitest";
import { createPushToTalk, type SpeechEngine } from "./pushToTalk";
afterEach(() => vi.useRealTimers());
function fixture() {
  const engine: SpeechEngine = {
    lang: "",
    continuous: false,
    interimResults: false,
    onstart: null,
    onresult: null,
    onerror: null,
    onend: null,
    start: vi.fn(),
    stop: vi.fn(),
    abort: vi.fn(),
  };
  const callbacks = {
    createEngine: () => engine,
    language: "en-US",
    onPhase: vi.fn(),
    onText: vi.fn(),
    onCommand: vi.fn(),
    onError: vi.fn(),
  };
  const control = createPushToTalk(callbacks);
  const result = (text: string, isFinal = true) =>
    engine.onresult?.({ results: [{ isFinal, 0: { transcript: text } }] });
  control.press();
  engine.onstart?.();
  return { engine, callbacks, control, result };
}
it("sends the final transcript exactly once after release and recognition ends", () => {
  const { engine, callbacks, control, result } = fixture();
  result("open cal", false);
  result("open Calendar");
  expect(callbacks.onCommand).not.toHaveBeenCalled();
  control.release();
  control.release();
  expect(engine.stop).toHaveBeenCalledOnce();
  expect(callbacks.onCommand).not.toHaveBeenCalled();
  engine.onend?.();
  expect(callbacks.onCommand).toHaveBeenCalledExactlyOnceWith("open Calendar");
});
it("waits for release even when the recognizer ends first", () => {
  const { engine, callbacks, control, result } = fixture();
  result("restart pc");
  engine.onend?.();
  expect(callbacks.onCommand).not.toHaveBeenCalled();
  control.release();
  expect(callbacks.onCommand).toHaveBeenCalledExactlyOnceWith("restart pc");
});
it("never executes partial speech or cancelled recordings, including late results", () => {
  const { engine, callbacks, control, result } = fixture();
  result("restart", false);
  const lateEnd = engine.onend;
  control.cancel();
  lateEnd?.();
  expect(engine.abort).toHaveBeenCalledOnce();
  expect(callbacks.onCommand).not.toHaveBeenCalled();
  control.press();
  engine.onstart?.();
  result("restart", false);
  control.release();
  engine.onend?.();
  expect(callbacks.onCommand).not.toHaveBeenCalled();
  expect(callbacks.onError).toHaveBeenCalled();
});
it("waits for microphone permission before stopping a released recording", () => {
  const { engine, callbacks, control } = fixture();
  control.cancel();
  vi.mocked(engine.stop).mockClear();
  control.press();
  control.release();
  expect(engine.stop).not.toHaveBeenCalled();
  engine.onstart?.();
  expect(engine.stop).toHaveBeenCalledOnce();
  engine.onend?.();
  expect(callbacks.onCommand).not.toHaveBeenCalled();
});
it("bounds recording and final-transcript waits and releases the microphone", () => {
  vi.useFakeTimers();
  const { engine, callbacks } = fixture();
  vi.advanceTimersByTime(20000);
  expect(engine.stop).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(8000);
  expect(engine.abort).toHaveBeenCalledOnce();
  expect(callbacks.onCommand).not.toHaveBeenCalled();
  expect(callbacks.onError).toHaveBeenCalledWith(
    expect.stringContaining("timed out"),
  );
});
it("explains denied microphone access and allows a later attempt", () => {
  const { engine, callbacks, control } = fixture();
  engine.onerror?.({ error: "not-allowed" });
  expect(callbacks.onError).toHaveBeenCalledWith(
    expect.stringContaining("Allow microphone"),
  );
  control.press();
  expect(engine.start).toHaveBeenCalledTimes(2);
  control.cancel();
});
