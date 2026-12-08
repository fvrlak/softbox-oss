import type { Server } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type {
  CodexTerminalManager,
  CodexTerminalSession,
} from "../harnesses/codexTerminal";
import {
  terminalControlSchema,
  MAX_TERMINAL_IMAGE_MESSAGE,
  type TerminalEvent,
  type TerminalSize,
} from "../shared/codexTerminal";
import { OPERATIONAL_LIMITS } from "../shared/operationalLimits";
import { TerminalAttachmentError } from "./terminalAttachments";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const hello = z
  .object({
    type: z.literal("attach"),
    ticket: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const renewal = hello.extend({ type: z.literal("renew") });
type Ticket = {
  session: CodexTerminalSession;
  origin: string;
  expiresAt: number;
};

// HTTP grants authorize an app once. A short-lived, single-use capability then
// attaches its view over WSS; it never exposes infrastructure or AI credentials.
export class TerminalSocketServer {
  private tickets = new Map<string, Ticket>();
  private sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_TERMINAL_IMAGE_MESSAGE,
    perMessageDeflate: false,
  });

  constructor(
    private manager: CodexTerminalManager,
    private available: () => boolean,
    private harness: "codex" | "opencode" = "codex",
  ) {}

  async issue(
    appId: string,
    revision: number,
    size: TerminalSize,
    origin: string,
    existingOnly = false,
  ) {
    if (!this.available()) throw new Error("Terminal unavailable");
    const url = new URL(origin);
    if (
      url.origin !== origin ||
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(url.hostname)
        ))
    )
      throw new Error("Invalid terminal origin");
    for (const [id, ticket] of this.tickets)
      if (ticket.expiresAt <= Date.now() || !ticket.session.running)
        this.tickets.delete(id);
    if (this.tickets.size >= 64)
      throw new Error("Too many pending terminal views");
    const session =
      this.manager.current(appId, revision) ??
      (existingOnly
        ? undefined
        : await this.manager.open(appId, revision, size));
    if (!session)
      throw new Error("Exit the native terminal before updating the runner");
    const ticket = randomBytes(32).toString("hex");
    const expiresAt = Date.now() + 30_000;
    this.tickets.set(hash(ticket), { session, origin, expiresAt });
    return { ticket, expiresAt, sessionId: session.id };
  }

  attach(server: Server) {
    server.on("upgrade", (req, socket, head) => {
      if (req.url !== `/__softbox/${this.harness}-terminal/socket`) return;
      if (
        !this.available() ||
        this.sockets.clients.size >= 128
      ) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
      }
      this.sockets.handleUpgrade(req, socket, head, (ws) =>
        this.connect(ws, req.headers.origin),
      );
    });
  }

  private connect(ws: WebSocket, origin: string | undefined) {
    let session: CodexTerminalSession | undefined;
    let detach: (() => void) | undefined;
    let authenticated = false;
    let bytes = 0;
    let pending = 0;
    let pendingBytes = 0;
    let queue = Promise.resolve();
    let buffering = false;
    let bufferedBytes = 0;
    const buffered: TerminalEvent[] = [];
    let needsSnapshot = false;
    let renewRequested = false;
    let renewedAt = Date.now();
    let renewRequest: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(
      () => ws.close(4003, "Authentication required"),
      5000,
    );
    let lease: ReturnType<typeof setTimeout> | undefined;
    const renewLease = () => {
      clearTimeout(lease);
      lease = setTimeout(() => ws.close(4000, "Renew terminal access"), 60_000);
      bytes = 0;
      renewedAt = Date.now();
      renewRequested = false;
      clearTimeout(renewRequest);
    };
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
      if (authenticated) send({ type: "heartbeat" });
    }, 15_000);
    ws.on("pong", () => {
      alive = true;
    });
    const requestRenewal = () => {
      if (renewRequested || ws.readyState !== WebSocket.OPEN) return;
      renewRequested = true;
      // Coalesce terminal redraws, rather than issuing unbounded grants during
      // a burst. The headless terminal keeps the latest screen in bounded RAM.
      renewRequest = setTimeout(() => send({ type: "renew-required" }),
        Math.max(0, 5000 - (Date.now() - renewedAt)));
    };
    const send = (event: { type: string; [key: string]: unknown }) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const data = JSON.stringify(event);
      const length = Buffer.byteLength(data);
      if (event.type === "output" &&
          (needsSnapshot || bytes + length > OPERATIONAL_LIMITS.responseBytes - 256 * 1024)) {
        needsSnapshot = true;
        requestRenewal();
        return;
      }
      bytes += length;
      if (
        bytes > OPERATIONAL_LIMITS.responseBytes ||
        ws.bufferedAmount > 512 * 1024
      )
        return ws.close(4000, "Reconnect terminal view");
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    };
    const restore = async () => {
      buffering = true;
      needsSnapshot = false;
      buffered.length = 0;
      bufferedBytes = 0;
      const snapshot = await session!.snapshot();
      if (ws.readyState !== WebSocket.OPEN) return;
      send({ type: "ready", sessionId: session!.id, ...snapshot,
        renewAfterMs: 30_000, heartbeatMs: 15_000, imageUploads: true });
      buffering = false;
      for (const event of buffered)
        if (event.type === "exit" || event.sequence > snapshot.sequence) send(event);
      buffered.length = 0;
      if (needsSnapshot) requestRenewal();
    };
    ws.on("message", (raw, binary) => {
      const inputBytes = Buffer.byteLength(raw.toString());
      if (
        binary ||
        pendingBytes + inputBytes > MAX_TERMINAL_IMAGE_MESSAGE ||
        pending >= 64
      ) {
        ws.close(4003, "Terminal input limit");
        return;
      }
      pending++;
      pendingBytes += inputBytes;
      queue = queue
        .then(async () => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const input: unknown = JSON.parse(raw.toString());
          const image =
            typeof input === "object" &&
            input !== null &&
            "type" in input &&
            input.type === "image";
          if (image) {
            if (!authenticated) throw new Error("Image transfer denied");
            if (bytes + inputBytes > OPERATIONAL_LIMITS.responseBytes) {
              if ("id" in input && typeof input.id === "string")
                send({
                  type: "image-error",
                  id: input.id.slice(0, 64),
                  message:
                    "Image transfer limit reached. Reconnect and retry this image.",
                });
              ws.close(4000, "Renew image transfer allowance");
              return;
            }
            bytes += inputBytes;
          } else {
            bytes += inputBytes;
            if (
              inputBytes > 70 * 1024 ||
              bytes > OPERATIONAL_LIMITS.responseBytes
            )
              throw new Error("Terminal input limit");
          }
          if (!authenticated) {
            const { ticket } = hello.parse(input);
            const grant = this.tickets.get(hash(ticket));
            if (
              !grant ||
              grant.expiresAt <= Date.now() ||
              origin !== grant.origin ||
              !this.available() ||
              !grant.session.running
            )
              throw new Error("Denied");
            this.tickets.delete(hash(ticket));
            session = grant.session;
            authenticated = true;
            clearTimeout(timer);
            renewLease();
            // Buffer while the emulator captures its screen, then forward only
            // newer output. Reconnect never sends historical input to Codex.
            buffering = true;
            detach = session.attach((event) => {
              if (!buffering) return send(event);
              bufferedBytes += Buffer.byteLength(JSON.stringify(event));
              if (bufferedBytes > OPERATIONAL_LIMITS.responseBytes) {
                needsSnapshot = true;
                if (event.type === "exit") buffered.push(event);
                return;
              }
              buffered.push(event);
            }, session.sequenceCursor);
            await restore();
            return;
          }
          if (!this.available()) throw new Error("Unavailable");
          // Native exit can precede credential/container cleanup. Keep the view
          // attached for its exit event instead of turning late keys into a
          // connection failure that would launch another process on retry.
          if (!session!.running) return;
          if (
            typeof input === "object" &&
            input !== null &&
            "type" in input &&
            input.type === "renew"
          ) {
            const { ticket } = renewal.parse(input);
            const grant = this.tickets.get(hash(ticket));
            if (
              !grant ||
              grant.expiresAt <= Date.now() ||
              grant.origin !== origin ||
              grant.session !== session
            )
              throw new Error("Denied");
            this.tickets.delete(hash(ticket));
            renewLease();
            send({ type: "renewed" });
            if (needsSnapshot) await restore();
            return;
          }
          const command = terminalControlSchema.parse(input);
          if (command.type === "image") {
            try {
              const path = await session!.attachImage(command);
              send({ type: "image-stored", id: command.id, path });
            } catch (error) {
              send({
                type: "image-error",
                id: command.id,
                message:
                  error instanceof TerminalAttachmentError
                    ? error.message
                    : "Could not attach image. Retry or check the machine’s storage.",
              });
            }
          } else if (command.type === "input")
            await session!.write(command.data);
          else if (command.type === "resize")
            await session!.resize(command.size);
          else await session!.interrupt();
        })
        .catch(() => ws.close(4003, "Terminal access unavailable"))
        .finally(() => {
          pending--;
          pendingBytes -= inputBytes;
        });
    });
    ws.on("error", () => ws.terminate());
    ws.once("close", () => {
      clearTimeout(timer);
      clearTimeout(lease);
      clearTimeout(renewRequest);
      clearInterval(ping);
      detach?.();
    });
  }

  close() {
    this.tickets.clear();
    for (const socket of this.sockets.clients) socket.terminate();
    this.sockets.close();
  }
}
