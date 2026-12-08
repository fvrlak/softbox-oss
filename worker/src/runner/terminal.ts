import { createInterface } from "node:readline";
import { z } from "zod";
import { CodexTerminalManager } from "../harnesses/codexTerminal";
import { CODEX_VERSION } from "../harnesses/transport";
import type { RunnerConfig } from "./config";
import {
  terminalSizeSchema,
  type TerminalEvent,
} from "../shared/codexTerminal";

const controlSchema = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("input"), data: z.string().max(64 * 1024) })
    .strict(),
  terminalSizeSchema.extend({ type: z.literal("resize") }),
  z
    .object({ type: z.enum(["interrupt", "detach", "attach", "exit"]) })
    .strict(),
]);

// Trusted operator prototype. Browser routing/authenticated streaming is Phase 2.
// With a real terminal, bytes pass unchanged; pipes use JSON-lines controls.
export async function runNativeTerminal(
  config: RunnerConfig,
  appId: string,
  revision: number,
) {
  const manager = new CodexTerminalManager(config);
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const size = () => ({
    cols: process.stdout.columns || 100,
    rows: process.stdout.rows || 30,
  });
  try {
    const session = await manager.open(appId, revision, size());
    const output = (event: TerminalEvent) => {
      if (tty) {
        if (event.type === "output") process.stdout.write(event.data);
      } else process.stdout.write(JSON.stringify(event) + "\n");
    };
    let detach = session.attach(output);
    const stop = () => {
      void session.close();
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    if (!tty)
      process.stdout.write(
        JSON.stringify({
          type: "ready",
          appId,
          sessionId: session.id,
          codex: CODEX_VERSION,
        }) + "\n",
      );
    try {
      if (tty) {
        let input: Promise<void> = Promise.resolve();
        const write = (data: Buffer) => {
          input = input.then(() => session.write(data)).catch(stop);
        };
        const resize = () => {
          void session.resize(size()).catch(stop);
        };
        process.stdin.setRawMode(true);
        process.stdin.on("data", write);
        process.stdout.on("resize", resize);
        process.stdin.resume();
        try {
          await session.closed;
        } finally {
          process.stdin.off("data", write);
          process.stdout.off("resize", resize);
          process.stdin.setRawMode(false);
          process.stdin.pause();
        }
      } else {
        const lines = createInterface({
          input: process.stdin,
          crlfDelay: Infinity,
        });
        void session.closed.then(() => {
          lines.close();
          process.stdin.pause();
        });
        for await (const line of lines) {
          try {
            if (Buffer.byteLength(line) > 128 * 1024)
              throw new Error("Control too large");
            const command = controlSchema.parse(JSON.parse(line));
            switch (command.type) {
              case "input":
                await session.write(command.data);
                break;
              case "resize":
                await session.resize({
                  cols: command.cols,
                  rows: command.rows,
                });
                break;
              case "interrupt":
                await session.interrupt();
                break;
              case "detach":
                detach();
                break;
              case "attach":
                detach();
                detach = session.attach(output);
                break;
              case "exit":
                await session.close();
                break;
            }
          } catch {
            process.stdout.write(
              '{"type":"error","message":"Terminal command failed"}\n',
            );
          }
        }
      }
    } finally {
      detach();
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
    }
  } finally {
    await manager.close();
  }
}
