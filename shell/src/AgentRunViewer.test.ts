import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActivityList, AgentRunViewer } from "./AgentRunViewer";
import type { AgentActivityRecord } from "@shared/agentActivity";
const mocks = vi.hoisted(() => ({ query: vi.fn(), paginate: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: mocks.query,
  usePaginatedQuery: mocks.paginate,
}));
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.query.mockReturnValue({ text: "Full command output\nNo lines lost" });
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
});
const items: AgentActivityRecord[] = Array.from(
  { length: 1000 },
  (_, index) => ({
    _id: `id-${index}`,
    itemId: `item-${index}`,
    kind: "command",
    label: `Command ${index}`,
    status: "completed",
    sequence: index,
    updatedAt: index,
    detailChunks: 1,
  }),
);

it("virtualizes long timelines without discarding older entries", async () => {
  const select = vi.fn();
  await act(async () =>
    root.render(
      createElement(ActivityList, {
        items,
        selectedId: null,
        onSelect: select,
        runFinished: false,
      }),
    ),
  );
  expect(container.querySelectorAll('[role="listitem"]').length).toBeLessThan(
    20,
  );
  const viewport = container.querySelector(
    '[aria-label="Agent activity, newest first"]',
  )!;
  await act(async () => {
    viewport.scrollTop = 62 * 900;
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(container.textContent).toContain("Command 900");
  expect(container.querySelectorAll('[role="listitem"]').length).toBeLessThan(
    20,
  );
  await act(async () =>
    (container.querySelector("button") as HTMLButtonElement).click(),
  );
  expect(select).toHaveBeenCalledWith(items[897]);
});

it("keeps activity and final response separate and lets users inspect full output", async () => {
  mocks.paginate.mockReturnValue({
    results: [items[0]],
    status: "CanLoadMore",
    loadMore: vi.fn(),
  });
  const reply = "Final response\n\n" + "Detailed result. ".repeat(100);
  const turn = {
    id: "run",
    prompt: "Build it",
    reply,
    status: "completed",
    submittedAt: 1,
    activityVersion: 1,
    agentStatus: "completed",
  };
  await act(async () =>
    root.render(createElement(AgentRunViewer, { turn, latest: true })),
  );
  expect(container.textContent).toContain(reply);
  expect(container.textContent).toContain("Command 0");
  expect(container.textContent).toContain("Load older activity");
  await act(async () =>
    (container.querySelector(".run-activity-row") as HTMLButtonElement).click(),
  );
  expect(container.textContent).toContain("Full command output\nNo lines lost");
  expect(container.textContent).toContain(reply);
});
