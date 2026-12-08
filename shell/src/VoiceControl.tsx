import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Mic, Settings2, X, ChevronUp } from "lucide-react";
import {
  voiceResultSchema,
  type VoiceAction,
  type VoiceApp,
} from "@shared/voice";
import {
  createPushToTalk,
  speechEngineConstructor,
  type SpeechPhase,
} from "./pushToTalk";
import { ConnectionSettings } from "./ConnectionSettings";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "./components/ui/dialog";
import "./VoiceControl.css";

export function VoiceControl({
  shellId,
  focusedAppId,
  apps,
  disabled,
  onOpenApp,
  onCloseApp,
  onDraftEdit,
}: {
  shellId: string;
  focusedAppId: string | null;
  apps: VoiceApp[];
  disabled: boolean;
  onOpenApp: (appId: string) => Promise<void>;
  onCloseApp: () => void;
  onDraftEdit: (appId: string, transcript: string) => void;
}) {
  const connections = useQuery("connections:status" as any, {});
  const machine = useQuery("workspaceControl:status" as any, {});
  const power = useMutation("workspaceControl:request" as any);
  const [phase, setPhase] = useState<SpeechPhase>("idle");
  const [text, setText] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [settings, setSettings] = useState(false);
  const [confirmation, setConfirmation] = useState<
    "restart" | "shutdown" | null
  >(null);
  const active = useRef(false);
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const current = useRef({
    focusedAppId,
    apps,
    disabled,
    machine,
    connected: Boolean(connections?.typesafe),
    onOpenApp,
    onCloseApp,
    onDraftEdit,
  });
  current.current = {
    focusedAppId,
    apps,
    disabled,
    machine,
    connected: Boolean(connections?.typesafe),
    onOpenApp,
    onCloseApp,
    onDraftEdit,
  };
  const supported = Boolean(speechEngineConstructor());
  const blocked =
    disabled ||
    !machine ||
    machine.status !== "ready" ||
    Boolean(machine.operation);
  const submitRef = useRef<(transcript: string) => void>(() => {});
  const speech = useRef<ReturnType<typeof createPushToTalk> | null>(null);
  if (!speech.current)
    speech.current = createPushToTalk({
      createEngine: () => {
        const Engine = speechEngineConstructor();
        if (!Engine) throw new Error();
        return new Engine();
      },
      language: document.documentElement.lang || navigator.language || "en-US",
      onPhase: setPhase,
      onText: setText,
      onError: setMessage,
      onCommand: (transcript) => submitRef.current(transcript),
    });
  function cancel() {
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    speech.current?.cancel();
    active.current = false;
    setBusy(false);
    setConfirmation(null);
  }
  useEffect(() => {
    cancel();
  }, [focusedAppId, blocked, connections?.typesafe]);
  useEffect(() => {
    const blur = () => cancel();
    const hidden = () => {
      if (document.hidden) cancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        cancel();
        setExpanded(false);
      }
    };
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("keydown", escape);
    return () => {
      generation.current++;
      pending.current?.abort();
      speech.current?.cancel();
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("keydown", escape);
    };
  }, []);

  async function submit(transcript: string) {
    if (active.current || blocked || !transcript.trim()) return;
    if (!current.current.connected) {
      setSettings(true);
      return;
    }
    active.current = true;
    setBusy(true);
    setMessage("");
    setText(transcript);
    setConfirmation(null);
    const epoch = ++generation.current;
    const focus = current.current.focusedAppId;
    const controller = new AbortController();
    pending.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch("/api/voice/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ transcript, shellId, focusedAppId: focus }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.error || "Voice command failed. Please try again.",
        );
      if (
        epoch !== generation.current ||
        current.current.focusedAppId !== focus
      )
        return;
      const parsed = voiceResultSchema.parse(result);
      if (parsed.kind === "clarify") {
        setMessage(parsed.message);
        return;
      }
      await execute(parsed.command, transcript);
    } catch (error) {
      if (epoch === generation.current)
        setMessage(
          controller.signal.aborted
            ? "Voice command timed out. Please try again."
            : error instanceof Error
              ? error.message
              : "Voice command failed. Please try again.",
        );
    } finally {
      clearTimeout(timeout);
      if (epoch === generation.current) {
        active.current = false;
        setBusy(false);
        pending.current = null;
      }
    }
  }
  submitRef.current = (transcript) => void submit(transcript);

  async function execute(command: VoiceAction, transcript: string) {
    const context = current.current;
    if (
      context.disabled ||
      context.machine?.status !== "ready" ||
      context.machine.operation ||
      !context.connected
    )
      throw new Error("Your workspace changed. Please repeat the command.");
    if (command.action === "restart" || command.action === "shutdown") {
      const action = command.action === "restart" ? "restart" : "stop";
      if (context.machine.lifecycle && !context.machine.lifecycle.includes(action))
        throw new Error("Server power is managed by your hosting provider. Runner restart is available in Machines settings when supported.");
      setConfirmation(command.action);
      return;
    }
    const app = context.apps.find((app) => app.appId === command.appId);
    if (!app)
      throw new Error("That app is no longer available. Please try again.");
    if (command.action === "edit_app") {
      if (context.focusedAppId !== app.appId)
        throw new Error("The open app changed. Please repeat the command.");
      context.onDraftEdit(app.appId, transcript);
      setExpanded(false);
    } else if (command.action === "close_app") {
      if (context.focusedAppId !== app.appId)
        throw new Error("The open app changed. Please repeat the command.");
      setExpanded(false);
      context.onCloseApp();
    } else {
      await context.onOpenApp(app.appId);
      setMessage(`Opened ${app.name}.`);
    }
  }
  async function confirmPower() {
    if (!confirmation || active.current || blocked) return;
    active.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = await power({
        action: confirmation === "restart" ? "restart" : "stop",
      });
      if (!result.accepted)
        throw new Error("Another machine operation is in progress.");
      setConfirmation(null);
      setExpanded(false);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Power control failed.",
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  function press() {
    if (active.current || blocked || confirmation) return;
    setExpanded(true);
    setMessage("");
    if (!connections?.typesafe) {
      setSettings(true);
      return;
    }
    if (!supported) {
      setMessage(
        "This browser doesn’t support voice recognition. Use Chrome or type a command below.",
      );
      return;
    }
    speech.current?.press();
  }
  const recording = phase === "listening" || phase === "captured";
  const label =
    phase === "listening"
      ? "Listening… release to send"
      : phase === "captured"
        ? "Release to send"
        : phase === "transcribing"
          ? "Transcribing…"
          : busy
            ? "Understanding…"
            : "Hold to talk";
  return (
    <>
      <aside
        className={`voice-control${focusedAppId ? " voice-control--app" : ""}`}
        aria-label="Voice navigation"
      >
        {expanded && (
          <section className="voice-control__panel">
            <div className="voice-control__heading">
              <strong>Voice navigation</strong>
              <button
                aria-label="Close voice panel"
                onClick={() => {
                  cancel();
                  setExpanded(false);
                }}
              >
                <X size={16} />
              </button>
            </div>
            <p className="voice-control__hint">
              “Open Calendar”, “make this app darker”, or “restart the
              computer”.
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submit(text);
              }}
            >
              <label className="sr-only" htmlFor="voice-transcript">
                Recognized command
              </label>
              <input
                id="voice-transcript"
                value={text}
                maxLength={1000}
                onChange={(event) => setText(event.target.value)}
                placeholder="Or type a command…"
                disabled={phase !== "idle" || busy}
              />
              <button
                type="submit"
                disabled={!text.trim() || phase !== "idle" || busy || blocked}
              >
                Run command
              </button>
            </form>
            <p role="status" className="voice-control__message">
              {message ||
                (phase !== "idle" || busy
                  ? label
                  : "Hold the mic, speak, then release. You can also focus it and hold Space.")}
            </p>
            <p className="voice-control__privacy">
              Your browser transcribes speech; the transcript and app names go
              to TypeSafe.
            </p>
          </section>
        )}
        <div className="voice-control__bar">
          <button
            className={`voice-control__mic ${recording ? "is-listening" : ""}`}
            aria-label="Hold to talk"
            aria-pressed={recording}
            disabled={blocked || busy || phase === "transcribing"}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              press();
            }}
            onPointerUp={() => speech.current?.release()}
            onPointerCancel={() => cancel()}
            onKeyDown={(event) => {
              if (
                (event.key === " " || event.key === "Enter") &&
                !event.repeat
              ) {
                event.preventDefault();
                press();
              }
            }}
            onKeyUp={(event) => {
              if (event.key === " " || event.key === "Enter") {
                event.preventDefault();
                speech.current?.release();
              }
            }}
            onContextMenu={(event) => event.preventDefault()}
          >
            <Mic size={16} />
            <span>{label}</span>
          </button>
          <button
            aria-label="Show voice commands"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronUp size={16} />
          </button>
          <button
            aria-label="Voice connection settings"
            onClick={() => {
              cancel();
              setSettings(true);
            }}
          >
            <Settings2 size={16} />
          </button>
        </div>
      </aside>
      <Dialog open={settings} onOpenChange={setSettings}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Voice connection</DialogTitle>
            <DialogDescription>
              Connect your TypeSafe API key to enable Jev voice navigation.
            </DialogDescription>
          </DialogHeader>
          <ConnectionSettings section="features" />
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(confirmation)}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmation(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirmation === "restart"
                ? "Restart your machine?"
                : "Shut down your machine?"}
            </DialogTitle>
            <DialogDescription>
              {confirmation === "restart"
                ? "Your apps will be briefly unavailable while the machine restarts."
                : "Your apps will stay offline until you turn the machine on again."}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">Heard: “{text}”</p>
          {message && (
            <p role="alert" className="text-sm text-destructive">
              {message}
            </p>
          )}
          <div className="flex justify-end gap-4">
            <button disabled={busy} onClick={() => setConfirmation(null)}>
              Cancel
            </button>
            <button
              className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
              disabled={busy || blocked}
              onClick={() => void confirmPower()}
            >
              {busy
                ? "Please wait…"
                : confirmation === "restart"
                  ? "Restart"
                  : "Shut down"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
