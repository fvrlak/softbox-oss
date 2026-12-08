import type { AgentActivity } from "./shared/agentActivity";
import type { ThreadEvent, ThreadItem } from "@openai/codex-sdk";

export type AgentProgressHandler = (message: string, itemId?: string) => void;

function activity(item: ThreadItem): string | null {
  switch (item.type) {
    case "agent_message":
      return item.text;
    case "command_execution":
      return `${item.status === "in_progress" ? "Running" : item.status === "failed" ? "Failed" : "Finished"}: ${item.command}${item.exit_code === undefined ? "" : ` (exit ${item.exit_code})`}`;
    case "file_change":
      return `${item.status === "failed" ? "Failed to change files" : "Changed files"}: ${item.changes.map((change) => `${change.kind} ${change.path}`).join(", ")}`;
    case "mcp_tool_call":
      return `Tool ${item.server}.${item.tool}: ${item.status}`;
    case "web_search":
      return `Searching: ${item.query}`;
    case "todo_list":
      return item.items
        .map((todo) => `${todo.completed ? "✓" : "○"} ${todo.text}`)
        .join("\n");
    case "error":
      return item.message;
    // Do not publish reasoning or raw command/tool output to the chat.
    default:
      return null;
  }
}

export function describeActivity(
  item: ThreadItem,
  completed: boolean,
): AgentActivity | null {
  const message = activity(item);
  if (!message) return null;
  const kind = (
    {
      agent_message: "message",
      command_execution: "command",
      file_change: "files",
      mcp_tool_call: "tool",
      web_search: "search",
      todo_list: "plan",
      error: "error",
    } as const
  )[item.type as Exclude<ThreadItem["type"], "reasoning">];
  const status =
    item.type === "error" || ("status" in item && item.status === "failed")
      ? "failed"
      : completed
        ? "completed"
        : "running";
  let detail = message;
  if (item.type === "command_execution")
    detail = `$ ${item.command}\n\n${item.aggregated_output}${item.exit_code === undefined ? "" : `\n\nExit code: ${item.exit_code}`}`;
  if (item.type === "mcp_tool_call")
    detail = JSON.stringify(
      {
        tool: `${item.server}.${item.tool}`,
        result: item.result,
        error: item.error,
      },
      null,
      2,
    );
  return {
    itemId: item.id,
    kind,
    label: message.split("\n")[0].slice(0, 500),
    status,
    detail,
  };
}

export async function consumeCodexStream(
  events: AsyncIterable<ThreadEvent>,
  onProgress?: AgentProgressHandler,
  onActivity?: (item: AgentActivity) => void,
): Promise<{ finalResponse: string }> {
  let finalResponse = "";
  let completed = false;
  let finalItem: AgentActivity | null = null;
  for await (const event of events) {
    if (event.type === "error" || event.type === "turn.failed") {
      const message =
        event.type === "error" ? event.message : event.error.message;
      onActivity?.({
        itemId: "turn-error",
        kind: "error",
        label: "Codex failed",
        status: "failed",
        detail: message,
      });
      throw new Error(message);
    }
    if (event.type === "turn.completed") completed = true;
    if (
      event.type === "item.started" ||
      event.type === "item.updated" ||
      event.type === "item.completed"
    ) {
      const entry = describeActivity(
        event.item,
        event.type === "item.completed",
      );
      if (entry) onActivity?.(entry);
      const message = activity(event.item);
      if (message) onProgress?.(message, event.item.id);
      if (
        event.type === "item.completed" &&
        event.item.type === "agent_message"
      ) {
        finalResponse = event.item.text;
        finalItem = entry;
      }
    }
  }
  if (!completed)
    throw new Error("Codex stream ended before the turn completed.");
  if (finalItem) onActivity?.({ ...finalItem, kind: "response" });
  return { finalResponse };
}
