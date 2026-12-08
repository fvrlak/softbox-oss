import { afterEach, expect, it, vi } from "vitest";
import { createActivityRecorder } from "../src/activityRecorder";
import {
  activityChunks,
  ACTIVITY_CHUNK_SIZE,
  type AgentActivity,
} from "../src/shared/agentActivity";
const item = (id: number, detail = "output"): AgentActivity => ({
  itemId: `item-${id}`,
  kind: "command",
  label: "pnpm test",
  status: "running",
  detail,
});
afterEach(() => vi.useRealTimers());

it("keeps more than 24 distinct entries and coalesces partial snapshots of the same item", async () => {
  vi.useFakeTimers();
  const write = vi.fn().mockResolvedValue(undefined);
  const recorder = createActivityRecorder(write);
  for (let id = 0; id < 100; id++) recorder.record(item(id));
  recorder.record({ ...item(0, "finished output"), status: "completed" });
  await recorder.flush();
  expect(write).toHaveBeenCalledTimes(100);
  expect(write.mock.calls[0][0]).toMatchObject({
    sequence: 0,
    status: "completed",
    chunks: [{ part: 0, text: "finished output" }],
  });
  expect(write.mock.calls[99][0].sequence).toBe(99);
  await vi.advanceTimersByTimeAsync(1000);
  expect(write).toHaveBeenCalledTimes(100);
});

it("persists long Unicode output losslessly in bounded batches and only rewrites changed chunks", async () => {
  const text = "a".repeat(ACTIVITY_CHUNK_SIZE - 1) + "😀" + "z".repeat(200_000);
  expect(activityChunks(text).join("")).toBe(text);
  const write = vi.fn().mockResolvedValue(undefined);
  const recorder = createActivityRecorder(write);
  recorder.record(item(1, text));
  await recorder.flush();
  expect(write.mock.calls.every(([update]) => update.chunks.length <= 8)).toBe(
    true,
  );
  expect(
    write.mock.calls
      .flatMap(([update]) => update.chunks)
      .map((chunk) => chunk.text)
      .join(""),
  ).toBe(text);
  write.mockClear();
  recorder.record(item(1, text + "tail"));
  await recorder.flush();
  expect(write.mock.calls.flatMap(([update]) => update.chunks)).toHaveLength(1);
});

it("retries transient writes and surfaces persistent failures on flush", async () => {
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error("temporary"))
    .mockResolvedValue(undefined);
  const recorder = createActivityRecorder(write);
  recorder.record(item(1));
  await recorder.flush();
  expect(write).toHaveBeenCalledTimes(2);
  write.mockRejectedValue(new Error("offline"));
  recorder.record(item(2));
  await expect(recorder.flush()).rejects.toThrow("offline");
});
