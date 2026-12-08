import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useSessionTranscript, type ChatTurn } from "./sessionTranscript";

it("retains the full response when a short completion summary arrives and later jobs finish", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  let turns: ChatTurn[] = [];
  function Probe({ incoming }: { incoming: ChatTurn[] }) {
    turns = useSessionTranscript("app", incoming);
    return null;
  }
  const reply = "Full reply\n\n" + "Detailed explanation. ".repeat(60);
  const turn = { id: "run", prompt: "Build it", reply, submittedAt: 1, status: "running" };
  try {
    await act(async () => root.render(createElement(Probe, { incoming: [turn] })));
    await act(async () => root.render(createElement(Probe, { incoming: [{ ...turn, status: "completed", summary: "Short summary" }] })));
    expect(turns[0].reply).toBe(reply);
    await act(async () => root.render(createElement(Probe, { incoming: [{ ...turn, status: "completed" }, { ...turn, id: "next", submittedAt: 2 }] })));
    expect(turns[0].reply).toBe(reply);
    expect(turns[0].summary).toBe("Short summary");
  } finally {
    await act(async () => root.unmount());
    delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  }
});
