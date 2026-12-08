import { Marker, MarkerContent, MarkerIcon } from "./components/ui/marker";
import { useState } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  LoaderCircle,
  Terminal,
  FileDiff,
  MessageSquare,
  Wrench,
  Search,
  ListChecks,
} from "lucide-react";
import type { AgentActivityRecord } from "@shared/agentActivity";
import type { ChatTurn } from "./sessionTranscript";
import { MessageScrollerItem } from "./components/ui/message-scroller";
import "./AgentRunViewer.css";

const listRef = makeFunctionReference<"query", any, any>("agentActivity:list");
const detailRef = makeFunctionReference<"query", any, any>(
  "agentActivity:detail",
);
const runsRef = makeFunctionReference<"query", any, any>("agentActivity:runs");
const rowHeight = 62;
const viewportHeight = 310;
const icons = {
  command: Terminal,
  files: FileDiff,
  message: MessageSquare,
  tool: Wrench,
  search: Search,
  plan: ListChecks,
  error: CircleAlert,
  response: MessageSquare,
};

export function ActivityList({
  items,
  selectedId,
  onSelect,
  runFinished,
}: {
  items: AgentActivityRecord[];
  selectedId: string | null;
  onSelect: (item: AgentActivityRecord) => void;
  runFinished: boolean;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const start = Math.max(
    0,
    Math.min(items.length - 1, Math.floor(scrollTop / rowHeight) - 3),
  );
  const visible = items.slice(
    start,
    start + Math.ceil(viewportHeight / rowHeight) + 6,
  );
  return (
    <div
      className="run-activity-scroll"
      aria-label="Agent activity, newest first"
      tabIndex={0}
      style={{ maxHeight: viewportHeight }}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div
        role="list"
        style={{ height: items.length * rowHeight, position: "relative" }}
      >
        {visible.map((item, index) => {
          const Icon = icons[item.kind] ?? Wrench;
          const interrupted = runFinished && item.status === "running";
          const status = interrupted ? "interrupted" : item.status;
          return (
            <div
              role="listitem"
              key={item._id}
              style={{
                position: "absolute",
                top: (start + index) * rowHeight,
                height: rowHeight,
                width: "100%",
              }}
            >
              <Marker
                render={<button type="button" />}
                variant="border"
                className="run-activity-row"
                data-selected={selectedId === item._id}
                aria-expanded={selectedId === item._id}
                onClick={() => onSelect(item)}
              >
                <MarkerIcon className={`run-event-icon ${status}`}>
                  <Icon size={15} />
                </MarkerIcon>
                <MarkerContent className="run-event-text">
                  <span className="run-event-label">{item.label}</span>
                  <span className="run-event-meta">
                    {item.kind} · {status}
                  </span>
                </MarkerContent>
                {status === "running" ? (
                  <LoaderCircle
                    size={13}
                    className="animate-spin"
                    aria-label="Running"
                  />
                ) : status === "failed" || interrupted ? (
                  <CircleAlert size={13} />
                ) : (
                  <Check size={13} />
                )}
              </Marker>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ActivityDetail({
  runId,
  item,
  response = false,
}: {
  runId: string;
  item: AgentActivityRecord;
  response?: boolean;
}) {
  const [part, setPart] = useState(0);
  const currentPart = Math.min(part, Math.max(0, item.detailChunks - 1));
  const detail = useQuery(
    detailRef,
    item.detailChunks
      ? { runId, itemId: item.itemId, part: currentPart }
      : "skip",
  );
  return (
    <section className="run-event-detail" aria-label={`${item.kind} details`}>
      {!response && (
        <div className="run-detail-heading">
          <strong>{item.label}</strong>
        </div>
      )}
      <pre className={response ? "run-final-text" : undefined} tabIndex={0}>
        {item.detailChunks === 0
          ? "No additional output."
          : (detail?.text ?? "Loading output…")}
      </pre>
      {item.detailChunks > 1 && (
        <nav aria-label="Output sections" className="run-output-pages">
          <button
            type="button"
            disabled={currentPart === 0}
            onClick={() => setPart(currentPart - 1)}
          >
            Previous
          </button>
          <span>
            Section {currentPart + 1} of {item.detailChunks}
          </span>
          <button
            type="button"
            disabled={currentPart + 1 >= item.detailChunks}
            onClick={() => setPart(currentPart + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}

function RunActivity({
  runId,
  finished,
}: {
  runId: string;
  finished: boolean;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    listRef,
    { runId },
    { initialNumItems: 40 },
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const items = results as AgentActivityRecord[];
  const selected = items.find((item) => item._id === selectedId);
  return (
    <div className="run-activity">
      <p className="run-activity-caption">
        Latest activity first · Select an entry for details
      </p>
      {status === "LoadingFirstPage" ? (
        <p role="status">Loading activity…</p>
      ) : items.length === 0 ? (
        <p>No activity recorded yet.</p>
      ) : (
        <ActivityList
          items={items}
          selectedId={selectedId}
          runFinished={finished}
          onSelect={(item) =>
            setSelectedId((current) => (current === item._id ? null : item._id))
          }
        />
      )}
      {status === "CanLoadMore" && (
        <button
          className="run-load-more"
          type="button"
          onClick={() => loadMore(40)}
        >
          Load older activity
        </button>
      )}
      {status === "LoadingMore" && <p role="status">Loading older activity…</p>}
      {selected && (
        <ActivityDetail key={selected._id} runId={runId} item={selected} />
      )}
    </div>
  );
}

function FinalResponse({
  runId,
  response,
  expanded,
}: {
  runId: string;
  response: AgentActivityRecord;
  expanded: boolean;
}) {
  const [open, setOpen] = useState(expanded);
  return (
    <details
      className="run-response"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Final response</summary>
      {open && <ActivityDetail runId={runId} item={response} response />}
    </details>
  );
}

export function AgentRunViewer({
  turn,
  latest = false,
}: {
  turn: ChatTurn;
  latest?: boolean;
}) {
  const busy = turn.status === "pending" || turn.status === "running";
  const [expanded, setExpanded] = useState(busy || latest);
  return (
    <article className="agent-run" aria-label="Harness request">
      <div className="run-request">
        <span>You</span>
        <p>{turn.prompt}</p>
      </div>
      <div className="run-heading">
        <span>
          <Terminal size={15} /> Harness
        </span>
        <Marker className={`run-status ${turn.status}`} role="status">
          {busy && (
            <MarkerIcon>
              <LoaderCircle size={12} className="animate-spin" />
            </MarkerIcon>
          )}
          <MarkerContent>{turn.status}</MarkerContent>
        </Marker>
      </div>
      {turn.activityVersion ? (
        <>
          <button
            type="button"
            className="run-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}{" "}
            Activity & output
          </button>
          {expanded && (
            <RunActivity
              runId={turn.id}
              finished={
                !busy ||
                turn.agentStatus === "completed" ||
                turn.agentStatus === "failed"
              }
            />
          )}
        </>
      ) : (
        busy && (
          <p className="run-waiting">
            {turn.reply || "Waiting for agent activity…"}
          </p>
        )
      )}
      {turn.response && (
        <FinalResponse
          runId={turn.id}
          response={turn.response}
          expanded={latest || busy}
        />
      )}
      {!turn.response &&
        turn.reply &&
        ((!turn.activityVersion && !busy) ||
          turn.agentStatus === "completed") && (
          <details className="run-response" open={latest || busy}>
            <summary>Final response</summary>
            <div className="run-response-text">{turn.reply}</div>
          </details>
        )}
      {turn.status === "failed" && (
        <p className="run-failure">
          Run failed
          {turn.error
            ? `: ${turn.error}`
            : ". Open Versions for recovery details."}
        </p>
      )}
    </article>
  );
}

export function AgentRunHistory({ appId }: { appId: string }) {
  const { results, status, loadMore } = usePaginatedQuery(
    runsRef,
    { appId },
    { initialNumItems: 10 },
  );
  const turns = [...results].reverse() as ChatTurn[];
  return (
    <>
      {status === "CanLoadMore" && (
        <button
          type="button"
          className="run-load-more"
          onClick={() => loadMore(10)}
        >
          Load older requests
        </button>
      )}
      {(status === "LoadingFirstPage" || status === "LoadingMore") && (
        <p role="status">Loading requests…</p>
      )}
      {turns.map((turn, index) => (
        <MessageScrollerItem key={turn.id} messageId={turn.id}>
          <AgentRunViewer turn={turn} latest={index === turns.length - 1} />
        </MessageScrollerItem>
      ))}
    </>
  );
}
