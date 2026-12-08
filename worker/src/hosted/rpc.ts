import { type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";

export class CodexRpc extends EventEmitter {
  private nextId = 0;
  private pending = new Map<
    number,
    {
      resolve(value: any): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();
  private buffer = "";
  private closed = false;

  constructor(private child: ChildProcessWithoutNullStreams) {
    super();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.receive(chunk));
    // Never forward raw process output: it may include login URLs or credentials.
    child.stderr.resume();
    child.on("error", () => this.fail());
    child.on("exit", () => this.fail());
    child.stdin.on("error", () => this.fail());
  }

  async initialize() {
    await this.request("initialize", { clientInfo: { name: "softbox_runner", version: "3.0.0" } });
    this.send({ method: "initialized", params: {} });
  }

  request(method: string, params: unknown, timeoutMs = 20_000): Promise<any> {
    if (this.closed)
      return Promise.reject(new Error("Codex process is unavailable."));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Codex request timed out."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }

  private send(message: unknown) {
    if (!this.closed) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    if (this.buffer.length > 4 * 1024 * 1024) {
      this.close();
      return;
    }
    let end: number;
    while ((end = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        this.close();
        return;
      }
      if (message.method && message.id !== undefined) {
        // The runner never silently approves requests for extra permissions.
        this.send({
          id: message.id,
          error: {
            code: -32601,
            message:
              "Interactive requests are not supported by this runner.",
          },
        });
      } else if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        clearTimeout(pending.timer);
        this.pending.delete(message.id);
        if (message.error)
          pending.reject(
            new Error(
              "Codex rejected the request. Check connection and account access.",
            ),
          );
        else pending.resolve(message.result);
      } else if (message.method)
        this.emit("notification", message.method, message.params);
    }
  }

  private fail() {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Codex process stopped."));
    }
    this.pending.clear();
    this.emit("closed");
  }

  close() {
    // Kill the entire group, including an editing command still running on logout.
    if (this.child.pid) {
      try {
        process.kill(-this.child.pid, "SIGKILL");
      } catch {
        this.child.kill("SIGKILL");
      }
    }
    this.fail();
  }
}
