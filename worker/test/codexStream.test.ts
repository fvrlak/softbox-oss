import { expect, it, vi } from "vitest";
import type { ThreadEvent } from "@openai/codex-sdk";
import { consumeCodexStream } from "../src/codexStream";

const completed: ThreadEvent = { type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } };
async function* events(...items: ThreadEvent[]) { yield* items; }

it("publishes activity before completion, replaces message items by ID, and preserves the full final response", async () => {
  const progress = vi.fn();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const response = "Full response\n\n" + "More detail. ".repeat(100);
  const stream = (async function* (): AsyncGenerator<ThreadEvent> {
    yield { type: "item.started", item: { type: "command_execution", id: "cmd", command: "pnpm test", status: "in_progress", aggregated_output: "private output" } };
    yield { type: "item.updated", item: { type: "agent_message", id: "answer", text: "Full response" } };
    await gate;
    yield { type: "item.completed", item: { type: "agent_message", id: "answer", text: response } };
    yield completed;
  })();
  const pending = consumeCodexStream(stream, progress);
  await vi.waitFor(() => expect(progress).toHaveBeenCalledWith("Full response", "answer"));
  expect(progress).toHaveBeenCalledWith("Running: pnpm test", "cmd");
  release();
  expect((await pending).finalResponse).toBe(response);
  expect(progress).toHaveBeenLastCalledWith(response, "answer");
});

it("reports file and tool activity without publishing reasoning or tool payloads", async () => {
  const progress = vi.fn();
  await consumeCodexStream(events(
    { type: "item.completed", item: { type: "reasoning", id: "reason", text: "internal" } },
    { type: "item.completed", item: { type: "file_change", id: "files", status: "completed", changes: [{ path: "src/App.tsx", kind: "update" }] } },
    { type: "item.started", item: { type: "mcp_tool_call", id: "tool", server: "docs", tool: "read", arguments: { secret: "hidden" }, status: "in_progress" } },
    completed,
  ), progress);
  expect(progress.mock.calls).toEqual([
    ["Changed files: update src/App.tsx", "files"],
    ["Tool docs.read: in_progress", "tool"],
  ]);
});

it.each<ThreadEvent>([
  { type: "error", message: "disconnected" },
  { type: "turn.failed", error: { message: "disconnected" } },
])("rejects stream failures instead of reporting success", async event => {
  await expect(consumeCodexStream(events(event))).rejects.toThrow("disconnected");
});

it("rejects incomplete streams", async () => {
  await expect(consumeCodexStream(events({ type: "turn.started" }))).rejects.toThrow("before the turn completed");
});

it("records full command output and publishes the final response separately from activity", async () => {
  const activities = vi.fn();
  const output = "line\n".repeat(10_000);
  await consumeCodexStream(events(
    { type: "item.completed", item: { type: "command_execution", id: "cmd", command: "pnpm test", aggregated_output: output, status: "completed", exit_code: 0 } },
    { type: "item.completed", item: { type: "agent_message", id: "final", text: "Finished\n\nAll tests passed." } },
    completed,
  ), undefined, activities);
  expect(activities.mock.calls[0][0].detail).toContain(output);
  expect(activities.mock.calls.at(-1)?.[0]).toMatchObject({ itemId: "final", kind: "response", detail: "Finished\n\nAll tests passed." });
});
