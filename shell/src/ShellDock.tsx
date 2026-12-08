import { ChatLayoutPicker } from "./ChatLayoutPicker";
import { ConvexError } from "convex/values";
import { useChatLayout } from "./useChatLayout";
import type { ChatInsets } from "./chatLayout";
import { AgentRunHistory, AgentRunViewer } from "./AgentRunViewer";
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  PanelsTopLeft,
  LogOut,
  Activity,
  ArrowUp,
  Check,
  ChevronRight,
  History,
  LoaderCircle,
  MessageSquare,
  MousePointer2,
  SquareDashedMousePointer,
  SquareMousePointer,
  X,
} from "lucide-react";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./components/ui/message-scroller";
import type { ChatTurn } from "./sessionTranscript";
import "./ShellDock.css";

type Panel = "chat" | "tools" | "versions";
const CodexTerminal = lazy(() => import("./CodexTerminal").then((module) => ({ default: module.CodexTerminal })));
export type ShellDockProps = {
  onInsetsChange?: (insets: ChatInsets) => void;
  appId?: string | null;
  visible?: boolean;
  codexConnectionRevision?: number;
  terminalHarness?: "codex" | "opencode";
  incomingDraft?: { id: string; text: string } | null;
  onDraftConsumed?: () => void;
  appName: string;
  turns: ChatTurn[];
  suggestions: { id: string; label: string; prompt: string }[];
  submitting: boolean;
  promptDisabled: boolean;
  promptDisabledReason?: string;
  selectionMode: "elements" | "pixels" | null;
  selectionCount: number;
  versionLabel: string;
  progress: {
    status: string;
    label: string;
    steps: string;
    elapsed: string;
    detail: string | null;
  } | null;
  queuedTooLong: boolean;
  returningToDesktop: boolean;
  onSend: (prompt: string) => Promise<void>;
  onSelectMode: (mode: "elements" | "pixels" | null) => void;
  onClearSelection: () => void;
  onUseSelection?: () => void;
  onBackToDesktop: () => void;
  onOpenApps: () => void;
  onOpenVersions: () => void;
  onOpenPipeline: () => void;
  onOpenPerformance?: () => void;
};

export function ShellDock(props: ShellDockProps) {
  const [panel, setPanel] = useState<Panel | null>("chat");
  const [prompt, setPrompt] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const layout = useChatLayout(panel !== null, dockRef, props.onInsetsChange);
  const [layoutPickerOpen, setLayoutPickerOpen] = useState(false);
  const layoutButtonRef = useRef<HTMLButtonElement>(null);
  const chatButtonRef = useRef<HTMLButtonElement>(null);
  const sendingRef = useRef(false);
  const consumedDraft = useRef<string | null>(null);
  const focusDraft = useRef(false);
  useEffect(() => {
    const draft = props.incomingDraft;
    if (!draft || consumedDraft.current === draft.id) return;
    consumedDraft.current = draft.id;
    if (props.codexConnectionRevision) {
      setPanel("chat");
      return;
    }
    focusDraft.current = true;
    setPrompt((current) =>
      current ? `${current}\n\n${draft.text}` : draft.text,
    );
    setSendError(null);
    setPanel("chat");
    props.onDraftConsumed?.();
  }, [props.incomingDraft, props.onDraftConsumed, props.codexConnectionRevision]);
  useEffect(() => {
    if (focusDraft.current && panel === "chat") {
      inputRef.current?.focus({ preventScroll: true });
      focusDraft.current = false;
    }
  }, [prompt, panel]);
  const replySignature = props.turns
    .map((turn) => `${turn.id}:${turn.reply}:${turn.status}`)
    .join("|");
  const previousReply = useRef(replySignature);
  useEffect(() => {
    if (panel === "chat") setUnread(false);
    else if (replySignature !== previousReply.current) setUnread(true);
    previousReply.current = replySignature;
  }, [panel, replySignature]);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 128)}px`;
  }, [prompt, panel]);
  useEffect(() => {
    if (panel === "chat") inputRef.current?.focus({ preventScroll: true });
  }, [panel]);
  const togglePanel = (next: Panel) => {
    setLayoutPickerOpen(false);
    if (next === "chat") {
      props.onSelectMode(null);
      if (props.selectionCount > 0) props.onUseSelection?.();
    }
    setPanel(next);
  };
  const closeChat = () => {
    setPanel(null);
    chatButtonRef.current?.focus();
  };
  const busy =
    props.progress?.status === "running" ||
    props.progress?.status === "pending";
  const [currentStep, totalSteps] = (props.progress?.steps ?? "0/0")
    .split("/")
    .map(Number);
  const progressPercent =
    totalSteps > 0
      ? Math.min(100, Math.max(0, (currentStep / totalSteps) * 100))
      : 0;

  return (
    <div
      className="softbox-dock dark"
      ref={dockRef}
      data-chat-position={layout.effective.position}
      data-chat-mode={layout.effective.mode}
      data-chat-open={panel !== null}
      style={
        { "--chat-panel-size": `${layout.effective.size}px` } as CSSProperties
      }
      onKeyDown={(event) => {
        if (event.key === "Escape" && layoutPickerOpen) {
          event.stopPropagation();
          setLayoutPickerOpen(false);
          layoutButtonRef.current?.focus();
          return;
        }
        if (event.key === "Escape" && panel) {
          event.stopPropagation();
          const trigger = dockRef.current?.querySelector<HTMLButtonElement>(
            `[aria-controls="softbox-${panel}"]`,
          );
          setPanel(null);
          trigger?.focus();
        }
      }}
    >
      {layout.resizing && (
        <div className="chat-resize-shield" aria-hidden="true" />
      )}
      <div className="dock-window dock-surface">
        {panel !== null && layout.effective.position !== "floating" && (
          <div
            className="chat-resize-handle"
            role="separator"
            tabIndex={0}
            aria-label="Resize chat panel"
            aria-controls="softbox-chat"
            aria-orientation={
              layout.effective.position === "bottom" ? "horizontal" : "vertical"
            }
            aria-valuenow={layout.effective.size}
            aria-valuemin={layout.effective.min}
            aria-valuemax={layout.effective.max}
            {...layout.resizeHandle}
          />
        )}
      {/* Stay mounted while hidden so drafts and scroll position survive toggling. */}
      <section
        id="softbox-chat"
        aria-label={`Chat about ${props.appName}`}
        className="dock-chat"
        hidden={panel !== "chat"}
      >
        <header className="dock-header">
          <div className="dock-chat-heading">
            <span className="dock-codex-mark">
              <MessageSquare size={16} />
            </span>
            <div>
              <h2>Chat</h2>
              <button
                type="button"
                className="dock-app-name"
                onClick={props.onOpenApps}
              >
                {props.appName}
                <ChevronRight size={11} />
              </button>
            </div>
          </div>
          <div className="dock-header-actions">
            <button
              ref={layoutButtonRef}
              type="button"
              className="dock-icon-button"
              aria-label="Panel layout"
              aria-expanded={layoutPickerOpen}
              aria-controls="chat-layout-picker"
              onClick={() => setLayoutPickerOpen((current) => !current)}
            >
              <PanelsTopLeft size={16} />
            </button>
            <button
              type="button"
              className="dock-icon-button"
              aria-label="Close chat"
              onClick={closeChat}
            >
              <X size={16} />
            </button>
          </div>
        </header>
        {layoutPickerOpen && (
          <ChatLayoutPicker
            preference={layout.preference}
            mobile={layout.effective.mobile}
            onChange={layout.update}
          />
        )}
        {props.appId && props.codexConnectionRevision ? <Suspense fallback={<p role="status">Loading {props.terminalHarness === "opencode" ? "OpenCode" : "Codex"}…</p>}><CodexTerminal
            key={`${props.appId}:${props.terminalHarness ?? "codex"}`} harness={props.terminalHarness} appId={props.appId} connectionRevision={props.codexConnectionRevision}
            incomingDraft={props.incomingDraft} onDraftConsumed={props.onDraftConsumed}
            visible={props.visible !== false && panel === "chat"} disabledReason={props.promptDisabled ? props.promptDisabledReason ?? "App source is unavailable." : undefined}
          /></Suspense> : <><div className="dock-transcript"><MessageScrollerProvider
            autoScroll
            defaultScrollPosition="end"
            scrollPreviousItemPeek={12}
          >
            <MessageScroller>
              <MessageScrollerViewport aria-label="Conversation">
                <MessageScrollerContent className="gap-5 p-4">
                  {props.turns.length === 0 ? (
                    <MessageScrollerItem messageId="welcome">
                      <div className="dock-welcome">
                        <span className="dock-welcome-icon">
                          <MessageSquare size={23} strokeWidth={1.5} />
                        </span>
                        <h3>What would you like to change?</h3>
                        <p>Ask your harness to help shape {props.appName}.</p>
                        <div className="dock-suggestions">
                          {props.suggestions.map((suggestion) => (
                            <button
                              type="button"
                              key={suggestion.id}
                              disabled={
                                props.submitting
                              }
                              onClick={() => {
                                setPrompt(suggestion.prompt);
                                inputRef.current?.focus();
                              }}
                            >
                              {suggestion.label}
                              <ArrowUp size={12} />
                            </button>
                          ))}
                        </div>
                      </div>
                    </MessageScrollerItem>
                  ) : props.appId ? (
                    <AgentRunHistory key={props.appId} appId={props.appId} />
                  ) : (
                    props.turns.map((turn, index) => (
                      <MessageScrollerItem key={turn.id} messageId={turn.id}>
                        <AgentRunViewer
                          turn={turn}
                          latest={index === props.turns.length - 1}
                        />
                      </MessageScrollerItem>
                    ))
                  )}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton
                aria-label="Jump to latest message"
                className="rounded-full border border-white/10 shadow-lg"
              />
            </MessageScroller>
          </MessageScrollerProvider>
        </div>
        <form
          className="dock-composer"
          onSubmit={async (event) => {
            event.preventDefault();
            if (
              !prompt.trim() ||
              props.promptDisabled ||
              props.submitting ||
              sendingRef.current
            )
              return;
            sendingRef.current = true;
            setSendError(null);
            try {
              await props.onSend(prompt.trim());
              setPrompt("");
            } catch (error) {
              setSendError(
                error instanceof ConvexError && typeof error.data === "string"
                  ? error.data
                  : error instanceof Error
                  ? error.message
                  : "Could not send. Please try again.",
              );
            } finally {
              sendingRef.current = false;
              requestAnimationFrame(() =>
                inputRef.current?.focus({ preventScroll: true }),
              );
            }
          }}
        >
          {props.selectionCount > 0 && (
            <div className="dock-selection">
              <MousePointer2 size={12} />
              <span>{props.selectionCount} selected</span>
              <button
                type="button"
                aria-label="Clear selection"
                onClick={props.onClearSelection}
              >
                <X size={12} />
              </button>
            </div>
          )}
          {props.promptDisabledReason && <p role="status" className="dock-send-error">{props.promptDisabledReason}</p>}
          {sendError && (
            <p role="alert" className="dock-send-error">
              {sendError}
            </p>
          )}
          <div className="dock-input-wrap">
            <textarea
              ref={inputRef}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              aria-label="Message harness"
              placeholder={
                props.promptDisabled
                  ? props.promptDisabledReason ?? "Restore app source to send a message…"
                  : "Describe what you want to change…"
              }
              disabled={props.promptDisabled || props.submitting}
              rows={1}
            />
            <button
              type="submit"
              className="dock-send"
              disabled={
                !prompt.trim() || props.promptDisabled || props.submitting
              }
              aria-label={props.submitting ? "Sending message" : "Send message"}
            >
              {props.submitting ? (
                <LoaderCircle size={16} className="animate-spin" />
              ) : (
                <ArrowUp size={17} />
              )}
            </button>
          </div>
          <div className="dock-composer-footer">
            <span>Harness</span>
            <span>Enter to send · Shift + Enter for new line</span>
          </div>
        </form></>}
      </section>

      {panel === "tools" && (
        <section
          id="softbox-tools"
          aria-label="Tools"
          className="dock-popover"
        >
          <div className="dock-popover-heading">
            <h2>Tools</h2>
            <span>
              {props.selectionCount > 0
                ? `${props.selectionCount} selected`
                : "Select & edit"}
            </span>
            <button type="button" className="dock-icon-button" aria-label="Close tools" onClick={closeChat}><X size={16} /></button>
          </div>
          <div className="dock-tool-group">
            <button
              type="button"
              aria-pressed={props.selectionMode === "elements"}
              onClick={() => {
                props.onSelectMode(
                  props.selectionMode === "elements" ? null : "elements",
                );
                setPanel(null);
              }}
            >
              <SquareMousePointer size={18} />
              <span>
                Select element<small>Target an element and its styles</small>
              </span>
              {props.selectionMode === "elements" && <Check size={14} />}
            </button>
            <button
              type="button"
              aria-pressed={props.selectionMode === "pixels"}
              onClick={() => {
                props.onSelectMode(
                  props.selectionMode === "pixels" ? null : "pixels",
                );
                setPanel(null);
              }}
            >
              <SquareDashedMousePointer size={18} />
              <span>
                Select region<small>Draw an area to change</small>
              </span>
              {props.selectionMode === "pixels" && <Check size={14} />}
            </button>
          </div>
          {props.onOpenPerformance && <>
          <div className="dock-popover-divider" />
          <button
            type="button"
            className="dock-menu-row"
            onClick={() => {
              setPanel(null);
              props.onOpenPerformance?.();
            }}
          >
            <Activity size={16} />
            <span>
              Task Manager<small>View machine activity and resource usage</small>
            </span>
            <ChevronRight size={14} />
          </button>
          </>}
        </section>
      )}

      {panel === "versions" && (
        <section
          id="softbox-versions"
          aria-label="Versions and progress"
          className="dock-popover"
        >
          <div className="dock-popover-heading">
            <h2>Versions</h2>
            <span>{props.appName}</span>
            <button type="button" className="dock-icon-button" aria-label="Close versions" onClick={closeChat}><X size={16} /></button>
          </div>
          <button
            type="button"
            className="dock-menu-row"
            onClick={() => {
              setPanel(null);
              props.onOpenVersions();
            }}
          >
            <History size={17} />
            <span>
              Version history<small>Preview and manage versions</small>
            </span>
            <b>{props.versionLabel}</b>
            <ChevronRight size={14} />
          </button>
          <div className="dock-popover-divider" />
          {props.progress ? (
            <button
              type="button"
              className="dock-run"
              onClick={() => {
                setPanel(null);
                props.onOpenPipeline();
              }}
            >
              <span className="dock-run-heading">
                <span className={`dock-status is-${props.progress.status}`}>
                  {busy ? (
                    <LoaderCircle size={13} className="animate-spin" />
                  ) : props.progress.status === "completed" ? (
                    <Check size={13} />
                  ) : null}
                  {props.progress.label}
                </span>
                <span>
                  {props.progress.steps} · {props.progress.elapsed}
                  <ChevronRight size={13} />
                </span>
              </span>
              <span className="dock-progress-track">
                <span
                  style={{
                    width: `${progressPercent}%`,
                  }}
                />
              </span>
              <small>
                {props.queuedTooLong
                  ? "Waiting for the worker. Open run details to investigate."
                  : props.progress.detail || "View run details"}
              </small>
            </button>
          ) : (
            <p className="dock-no-runs">Your next run will appear here.</p>
          )}
        </section>
      )}

      {props.selectionMode && (
        <div className="dock-selection-hint" role="status">
          <span>
            {props.selectionMode === "elements"
              ? "Click an element to select it"
              : "Drag to select a region"}
          </span>
          <button
            type="button"
            onClick={() => {
              togglePanel("chat");
            }}
          >
            Done{props.selectionCount > 0 ? ` (${props.selectionCount})` : ""}
          </button>
        </div>
      )}
      <nav className="dock-controls" aria-label="App controls">
        <button
          type="button"
          aria-label="Back to Desktop"
          title="Back to Desktop"
          disabled={props.returningToDesktop}
          onClick={props.onBackToDesktop}
        >
          <LogOut size={18} />
        </button>
        <button
          ref={chatButtonRef}
          type="button"
          aria-label={unread ? "Chat, new messages" : "Chat"}
          aria-expanded={panel === "chat"}
          aria-controls="softbox-chat"
          onClick={() => togglePanel("chat")}
        >
          <span className="dock-chat-icon">
            <MessageSquare size={16} />
            {unread && <i className="dock-unread" />}
          </span>
          <span>Chat</span>
        </button>
        <button
          type="button"
          aria-expanded={panel === "tools"}
          aria-controls="softbox-tools"
          data-active={Boolean(props.selectionMode)}
          onClick={() => togglePanel("tools")}
        >
          <MousePointer2 size={16} />
          <span>Tools</span>
          {props.selectionCount > 0 && (
            <span className="dock-count">{props.selectionCount}</span>
          )}
        </button>
        <button
          type="button"
          aria-label="Versions and run progress"
          aria-expanded={panel === "versions"}
          aria-controls="softbox-versions"
          onClick={() => togglePanel("versions")}
        >
          <History size={16} />
          <span>{props.versionLabel}</span>
          {props.progress && (
            <span
              className={`dock-status dock-status-badge is-${props.progress.status}`}
            >
              {busy && <LoaderCircle size={11} className="animate-spin" />}
              {props.progress.steps}
            </span>
          )}
        </button>
      </nav>
      </div>
    </div>
  );
}
