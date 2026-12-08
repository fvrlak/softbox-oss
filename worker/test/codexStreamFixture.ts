import type { ThreadEvent } from "@openai/codex-sdk";

export function streamedRun(run: (...args: any[]) => Promise<{ finalResponse: string }>) {
  return async (...args: any[]) => ({
    events: (async function* (): AsyncGenerator<ThreadEvent> {
      const result = await run(...args);
      yield { type: "item.completed", item: { id: "reply", type: "agent_message", text: result.finalResponse } };
      yield { type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } };
    })(),
  });
}
