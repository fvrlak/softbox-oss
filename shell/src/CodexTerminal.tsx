import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Paperclip } from "lucide-react";
import { MAX_TERMINAL_IMAGE_BYTES, terminalPaste } from "@shared/codexTerminal";
import type {
  TerminalControl,
  TerminalServerEvent,
} from "@shared/codexTerminal";
import "@xterm/xterm/css/xterm.css";
import "./CodexTerminal.css";

export function CodexTerminal(props: {
  harness?: "codex" | "opencode";
  appId: string;
  connectionRevision: number;
  visible: boolean;
  disabledReason?: string;
  incomingDraft?: { id: string; text: string } | null;
  onDraftConsumed?: () => void;
}) {
  const harness = props.harness ?? "codex";
  const label = harness === "opencode" ? "OpenCode" : "Codex";
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const send = useRef<(event: TerminalControl) => boolean>(() => false);
  const imageInput = useRef<HTMLInputElement>(null);
  const imageReply = useRef<{
    id: string;
    resolve: (path: string) => void;
    reject: (error: Error) => void;
  } | null>(null);
  const imagePending = useRef(false);
  const connectionReady = useRef(false);
  const [imageUploads, setImageUploads] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [attachmentStatus, setAttachmentStatus] = useState("");
  const [attachmentError, setAttachmentError] = useState("");
  const [addedContext, setAddedContext] = useState("");
  const [status, setStatus] = useState(`Connecting to ${label}…`);
  const [restart, setRestart] = useState(0);
  const [exited, setExited] = useState(false);
  const [retryable, setRetryable] = useState(false);
  const [connected, setConnected] = useState(false);
  const consumedDraft = useRef<string | null>(null);
  function paste(text: string) {
    const data = terminalPaste(text);
    for (let start = 0; start < data.length; ) {
      let end = Math.min(data.length, start + 8192);
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
      if (!send.current({ type: "input", data: data.slice(start, end) }))
        return false;
      start = end;
    }
    terminal.current?.focus();
    return true;
  }
  useEffect(() => {
    const draft = props.incomingDraft;
    if (
      !connected ||
      !props.visible ||
      terminal.current?.options.disableStdin ||
      !draft ||
      consumedDraft.current === draft.id
    )
      return;
    if (uploading || !paste(draft.text)) return;
    consumedDraft.current = draft.id;
    if (
      draft.text.includes("Selected UI target") ||
      draft.text.includes("Selected pixel region")
    )
      setAddedContext(draft.text);
    props.onDraftConsumed?.();
  }, [
    connected,
    props.visible,
    props.incomingDraft,
    props.onDraftConsumed,
    uploading,
  ]);

  async function attachImage(file: File) {
    if (imagePending.current) return;
    setAttachmentError("");
    if (!connected) {
      setAttachmentError(
        `Wait for ${label} to reconnect, then paste the image again.`,
      );
      return;
    }
    if (!imageUploads) {
      setAttachmentError(
        "Install the latest runner in Settings → Updates to attach images.",
      );
      return;
    }
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setAttachmentError("Use a PNG, JPEG, or WebP image.");
      return;
    }
    if (file.size > MAX_TERMINAL_IMAGE_BYTES) {
      setAttachmentError("Images must be at most 2 MB.");
      return;
    }
    imagePending.current = true;
    if (terminal.current) terminal.current.options.disableStdin = true;
    setUploading(true);
    setAttachmentStatus("Attaching image…");
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(new Error("Could not read this image."));
        reader.readAsDataURL(file);
      });
      const id = crypto.randomUUID();
      const path = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          imageReply.current = null;
          reject(new Error("Image upload timed out. Paste it again to retry."));
        }, 30_000);
        imageReply.current = {
          id,
          resolve: (path) => {
            clearTimeout(timer);
            resolve(path);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        };
        if (
          !send.current({
            type: "image",
            id,
            mime: file.type as "image/png" | "image/jpeg" | "image/webp",
            data,
          })
        ) {
          imageReply.current.reject(
            new Error(`${label} disconnected. Paste the image again.`),
          );
          imageReply.current = null;
        }
      });
      imagePending.current = false;
      if (terminal.current)
        terminal.current.options.disableStdin = !connectionReady.current;
      if (
        !/^\/softbox\/attachments\/[a-f0-9-]+\.(png|jpg|webp)$/.test(path) ||
        !paste(path)
      )
        throw new Error(
          `Could not add the image to ${label}. Paste it again to retry.`,
        );
      setAttachmentStatus(
        `Image added to ${label}’s draft. Add your message and press Enter.`,
      );
    } catch (error) {
      setAttachmentStatus("");
      setAttachmentError(
        error instanceof Error ? error.message : "Could not attach image.",
      );
    } finally {
      imagePending.current = false;
      if (terminal.current)
        terminal.current.options.disableStdin = !connectionReady.current;
      setUploading(false);
    }
  }

  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      scrollback: 1000,
      disableStdin: true,
      theme: {
        background: "#101317",
        foreground: "#e2e8f0",
        cursor: "#b5dadd",
      },
    });
    const addon = new FitAddon();
    term.loadAddon(addon);
    term.open(host.current!);
    // Let the browser produce its paste event. Ctrl+V sent to a remote CLI
    // would instead ask that machine for an X11 clipboard it does not have.
    term.attachCustomKeyEventHandler(
      (event) =>
        !(
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          event.key.toLowerCase() === "v"
        ),
    );
    // The runner answers protocol queries even while detached. Do not duplicate
    // its replies or turn historical queries into input when restoring a screen.
    const queries = [
      { final: "n" },
      { prefix: "?", final: "n" },
      { final: "c" },
      { prefix: ">", final: "c" },
      { prefix: "=", final: "c" },
      { final: "t" },
    ].map((id) => term.parser.registerCsiHandler(id, () => true));
    term.onData((data) => {
      for (let start = 0; start < data.length; ) {
        let end = Math.min(data.length, start + 8192);
        if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
        send.current({ type: "input", data: data.slice(start, end) });
        start = end;
      }
    });
    terminal.current = term;
    fit.current = addon;
    return () => {
      terminal.current = null;
      fit.current = null;
      queries.forEach((q) => q.dispose());
      term.dispose();
    };
  }, []);

  useEffect(() => {
    const term = terminal.current!;
    term.options.disableStdin = true;
    connectionReady.current = false;
    setConnected(false);
    send.current = () => false;
    if (!props.visible || props.disabledReason) return;
    let disposed = false,
      ready = false,
      finished = false,
      cursor = 0,
      failures = 0;
    let socket: WebSocket | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let renewal: ReturnType<typeof setTimeout> | undefined;
    let handshake: ReturnType<typeof setTimeout> | undefined;
    let renewalAck: ReturnType<typeof setTimeout> | undefined;
    let renewAfterMs: number | undefined;
    let heartbeatMs: number | undefined;
    let lastMessageAt = performance.now();
    let openedAt = performance.now();
    let renewing = false;
    let attempt = 0;
    let activeSessionId = "";
    const controller = new AbortController();
    setExited(false);
    setRetryable(false);
    setImageUploads(false);
    const fitView = () => {
      if (disposed || !host.current?.clientWidth || !host.current.clientHeight)
        return;
      fit.current?.fit();
      if (ready)
        send.current({
          type: "resize",
          size: { cols: term.cols, rows: term.rows },
        });
    };
    const observer = new ResizeObserver(fitView);
    observer.observe(host.current!);
    fitView();
    const requestGrant = async () => {
      const response = await fetch(
        `/__softbox/apps/${props.appId}/${harness}-terminal`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectionRevision: props.connectionRevision,
            size: { cols: term.cols, rows: term.rows },
          }),
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(20_000),
          ]),
        },
      );
      return { response, grant: await response.json() };
    };
    const retry = (message: string) => {
      if (disposed || finished) return;
      attempt++;
      clearTimeout(reconnect);
      clearTimeout(handshake);
      clearTimeout(renewal);
      clearTimeout(renewalAck);
      const previous = socket;
      socket = undefined;
      previous?.close();
      renewing = false;
      ready = false;
      connectionReady.current = false;
      setConnected(false);
      term.options.disableStdin = true;
      imageReply.current?.reject(new Error(`${label} disconnected. Paste the image again to retry.`));
      imageReply.current = null;
      failures++;
      setRetryable(true);
      setStatus(message);
      reconnect = setTimeout(() => void connect(), Math.min(10_000, 500 * 2 ** Math.min(failures, 5)));
    };
    const scheduleRenewal = (
      current: WebSocket,
      sessionId: string,
      delay = renewAfterMs,
    ) => {
      clearTimeout(renewal);
      if (!delay) return; // Older runners keep their existing reconnect behavior.
      renewal = setTimeout(async () => {
        if (
          disposed ||
          finished ||
          renewing ||
          current !== socket ||
          current.readyState !== WebSocket.OPEN
        )
          return;
        try {
          renewing = true;
          const { response, grant } = await requestGrant();
          if (
            disposed ||
            finished ||
            current !== socket ||
            current.readyState !== WebSocket.OPEN
          )
            return;
          if (
            response.status === 401 ||
            response.status === 403 ||
            (response.ok && grant.sessionId !== sessionId)
          ) {
            current.close(4003, "Terminal access changed");
            return;
          }
          if (!response.ok) throw new Error("Renewal unavailable");
          current.send(JSON.stringify({ type: "renew", ticket: grant.ticket }));
          clearTimeout(renewalAck);
          renewalAck = setTimeout(() => {
            if (current === socket) retry(`${label} stopped responding. Reconnecting…`);
          }, 10_000);
        } catch {
          if (
            !disposed &&
            current === socket &&
            current.readyState === WebSocket.OPEN
          ) {
            renewing = false;
            scheduleRenewal(current, sessionId, 3000);
          }
        }
      }, delay);
    };
    const connect = async () => {
      if (disposed || finished) return;
      const generation = ++attempt;
      ready = false;
      term.options.disableStdin = true;
      if (!failures) setStatus(`Connecting to ${label}…`);
      try {
        const { response, grant } = await requestGrant();
        if (!response.ok)
          throw new Error(
            grant.error ?? `${label} is unavailable. Check Settings.`,
          );
        if (disposed || generation !== attempt) return;
        const url = new URL(grant.url);
        if (url.protocol !== "wss:")
          throw new Error("Secure terminal connection required.");
        const current = (socket = new WebSocket(url.href));
        activeSessionId = grant.sessionId;
        openedAt = lastMessageAt = performance.now();
        heartbeatMs = undefined;
        handshake = setTimeout(() => {
          if (current === socket && !ready) retry(`${label} did not restore its screen. Reconnecting…`);
        }, 20_000);
        current.onopen = () => {
          if (disposed || current !== socket) return;
          current.send(
            JSON.stringify({ type: "attach", ticket: grant.ticket }),
          );
        };
        current.onmessage = (message) => {
          if (disposed || current !== socket) return;
          lastMessageAt = performance.now();
          let event: TerminalServerEvent;
          try {
            event = JSON.parse(message.data);
            if (!event || typeof event !== "object" || typeof event.type !== "string") throw new Error("Invalid event");
          } catch {
            retry(`Invalid ${label} connection response. Reconnecting…`);
            return;
          }
          if (event.type === "ready") {
            setImageUploads(event.imageUploads === true);
            if (event.sessionId !== grant.sessionId) {
              current.close(4003, "Terminal session mismatch");
              return;
            }
            cursor = event.sequence;
            heartbeatMs = event.heartbeatMs && event.heartbeatMs >= 5000 && event.heartbeatMs <= 30_000
              ? event.heartbeatMs : undefined;
            renewAfterMs =
              event.renewAfterMs &&
              event.renewAfterMs >= 5000 &&
              event.renewAfterMs <= 45_000
                ? event.renewAfterMs
                : undefined;
            term.reset();
            term.resize(event.size.cols, event.size.rows);
            term.write(event.snapshot, () => {
              if (
                disposed ||
                current !== socket ||
                current.readyState !== WebSocket.OPEN ||
                finished
              )
                return;
              ready = true;
              clearTimeout(handshake);
              connectionReady.current = true;
              setConnected(true);
              failures = 0;
              setRetryable(false);
              term.options.disableStdin = false;
              setStatus("");
              fitView();
              term.focus();
              scheduleRenewal(current, grant.sessionId);
            });
          } else if (event.type === "renewed") {
            clearTimeout(renewalAck);
            renewing = false;
            scheduleRenewal(current, grant.sessionId);
          } else if (event.type === "renew-required") {
            if (!renewing) scheduleRenewal(current, grant.sessionId, 1);
          } else if (
            (event.type === "image-stored" || event.type === "image-error") &&
            event.id === imageReply.current?.id
          ) {
            const reply = imageReply.current;
            imageReply.current = null;
            if (event.type === "image-stored") reply.resolve(event.path);
            else reply.reject(new Error(event.message));
          } else if (event.type === "output" && event.sequence > cursor) {
            cursor = event.sequence;
            term.write(event.data);
          } else if (event.type === "exit") {
            imageReply.current?.reject(
              new Error(`${label} exited before the image was attached.`),
            );
            imageReply.current = null;
            clearTimeout(renewal);
            clearTimeout(renewalAck);
            clearTimeout(handshake);
            finished = true;
            setConnected(false);
            ready = false;
            connectionReady.current = false;
            term.options.disableStdin = true;
            setExited(true);
            setStatus(
              `${label} exited${event.exitCode ? ` (${event.exitCode})` : ""}.`,
            );
            current.close();
          }
        };
        current.onclose = () => {
          if (disposed || finished || current !== socket) return;
          retry("Connection lost. Reconnecting…");
        };
        current.onerror = () => {
          if (!disposed && current === socket) retry("Connection unavailable. Reconnecting…");
        };
      } catch (error) {
        if (disposed || generation !== attempt) return;
        retry(
          error instanceof Error ? error.message : `${label} connection failed.`,
        );
      }
    };
    const checkConnection = () => {
      if (disposed || finished || !socket) return;
      const now = performance.now();
      if ((!ready && now - openedAt >= 20_000) ||
          (ready && heartbeatMs && now - lastMessageAt > Math.max(45_000, heartbeatMs * 3)))
        retry(`${label} stopped responding. Reconnecting…`);
    };
    const wake = () => {
      if (document.visibilityState === "hidden") return;
      checkConnection();
      if (ready && socket && !renewing) scheduleRenewal(socket, activeSessionId, 1);
    };
    const healthCheck = setInterval(checkConnection, 5000);
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    send.current = (event) => {
      if (!ready || socket?.readyState !== WebSocket.OPEN) return false;
      if (imagePending.current && event.type !== "image") return false;
      if (socket.bufferedAmount > 256 * 1024) {
        setStatus("Connection interrupted. Unsent input was discarded.");
        socket.close();
        ready = false;
        return false;
      }
      socket.send(JSON.stringify(event));
      return true;
    };
    void connect();
    return () => {
      disposed = true;
      ready = false;
      connectionReady.current = false;
      term.options.disableStdin = true;
      controller.abort();
      clearTimeout(reconnect);
      clearTimeout(renewal);
      clearTimeout(handshake);
      clearTimeout(renewalAck);
      clearInterval(healthCheck);
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
      observer.disconnect();
      socket?.close();
      send.current = () => false;
      imageReply.current?.reject(
        new Error(
          `${label} view closed. Paste the image again after reconnecting.`,
        ),
      );
      imageReply.current = null;
    };
  }, [
    props.appId,
    props.connectionRevision, harness,
    props.visible,
    props.disabledReason,
    restart,
  ]);

  return (
    <div
      className="codex-terminal"
      onKeyDown={(event) => event.stopPropagation()}
      onPasteCapture={(event) => {
        const file =
          Array.from(event.clipboardData.files).find((file) =>
            file.type.startsWith("image/"),
          ) ??
          Array.from(event.clipboardData.items ?? [])
            .find(
              (item) => item.kind === "file" && item.type.startsWith("image/"),
            )
            ?.getAsFile();
        if (!file) return;
        event.preventDefault();
        event.stopPropagation();
        void attachImage(file);
      }}
    >
      {addedContext && (
        <details className="codex-terminal-context">
          <summary>Selection added to {label}’s draft</summary>
          <pre>{addedContext}</pre>
        </details>
      )}
      {(props.disabledReason || status) && (
        <div className="codex-terminal-status" role="status">
          {props.disabledReason || status}
          {exited && (
            <button
              type="button"
              onClick={() => setRestart((value) => value + 1)}
            >
              Open {label}
            </button>
          )}
          {!exited && retryable && <button type="button" onClick={() => setRestart(value => value + 1)}>Reconnect</button>}
        </div>
      )}
      <div
        ref={host}
        className="codex-terminal-screen"
        aria-label={`${label} terminal`}
      />
      <div className="codex-terminal-attachments">
        <input
          ref={imageInput}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void attachImage(file);
          }}
        />
        <button
          type="button"
          aria-label="Attach image"
          title="Attach image"
          disabled={!connected || uploading}
          onClick={() => imageInput.current?.click()}
        >
          <Paperclip size={15} />
        </button>
        {attachmentStatus && <span role="status">{attachmentStatus}</span>}
        {attachmentError && <span role="alert">{attachmentError}</span>}
      </div>
    </div>
  );
}
