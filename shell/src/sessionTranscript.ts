import type { AgentActivityRecord } from "@shared/agentActivity";
import { useEffect, useState } from "react";

export type ChatTurn = {
  response?: AgentActivityRecord | null;
  activityVersion?: number;
  agentStatus?: string;
  error?: string;
  id: string;
  prompt: string;
  reply: string;
  summary?: string;
  submittedAt: number;
  status: string;
};

// Keep observed turns when they fall out of the shell's recent-run query.
// This cache belongs to the mounted shell and never writes to storage.
export function useSessionTranscript(
  appId: string | null,
  incoming: ChatTurn[],
) {
  const [transcripts, setTranscripts] = useState<Record<string, ChatTurn[]>>(
    {},
  );
  const snapshot = JSON.stringify(incoming);
  useEffect(() => {
    if (!appId) return;
    const updates = JSON.parse(snapshot) as ChatTurn[];
    if (updates.length === 0) return;
    setTranscripts((current) => {
      const turns = new Map(
        (current[appId] ?? []).map((turn) => [turn.id, turn]),
      );
      for (const turn of updates) {
        // The query exposes only the latest completed job's summary. Retain it
        // on earlier turns when a later job completes.
        const summary = turn.summary || turns.get(turn.id)?.summary;
        turns.set(turn.id, {
          ...turn,
          summary,
          reply: turn.reply || turns.get(turn.id)?.reply || summary || "",
        });
      }
      const next = [...turns.values()].sort(
        (a, b) => a.submittedAt - b.submittedAt,
      );
      if (JSON.stringify(current[appId]) === JSON.stringify(next))
        return current;
      return { ...current, [appId]: next };
    });
  }, [appId, snapshot]);
  return appId ? (transcripts[appId] ?? []) : [];
}
