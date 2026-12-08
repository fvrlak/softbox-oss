// @vitest-environment node
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  options: null as any,
  key: "a".repeat(64),
  authenticated: false,
}));
vi.mock("ssh2", () => ({
  default: {
    Client: class extends EventEmitter {
      connect(options: any) {
        state.options = options;
        if (!options.hostVerifier(state.key))
          this.emit("error", new Error("private-provider-error"));
        else {
          state.authenticated = true;
          this.emit("ready");
        }
        return this;
      }
      destroy() {
        this.emit("close");
      }
      end() {
        this.emit("close");
      }
    },
  },
}));
import { connectVps, sshCommand } from "../../src/machines/vpsSsh";
afterEach(() => {
  state.authenticated = false;
  state.options = null;
});
it("pins the first SSH identity and rejects changed keys before authentication", async () => {
  const login = {
    host: "34.78.194.7",
    port: 22,
    username: "root",
    auth: "password" as const,
    secret: "private-password",
  };
  const connected = await connectVps(login);
  expect(connected.hostKey).toBe(state.key);
  connected.close();
  state.authenticated = false;
  await expect(connectVps(login, "b".repeat(64))).rejects.toThrow("host-key");
  expect(state.authenticated).toBe(false);
  expect(state.options.host).toBe(login.host);
});
function commandClient() {
  const channel = new EventEmitter() as any;
  channel.stderr = new PassThrough();
  channel.write = vi.fn();
  channel.end = vi.fn();
  channel.destroy = vi.fn();
  const client = new EventEmitter() as any;
  client.exec = vi.fn((_cmd, callback) => callback(null, channel));
  client.destroy = vi.fn();
  return { client, channel };
}
it.each([true, false])(
  "separates sudo authentication from installer stdin, password required=%s",
  async (required) => {
    const { client, channel } = commandClient();
    const result = sshCommand(client, "sudo-command", "installer-script", {
      marker: "ready-token",
      password: "private-password",
    });
    expect(channel.end).not.toHaveBeenCalled();
    if (required) {
      channel.stderr.write("ready-");
      channel.stderr.write("token");
    }
    channel.emit("data", Buffer.from("ready-"));
    channel.emit("data", Buffer.from("tokenresult"));
    expect(channel.end).toHaveBeenCalledWith("installer-script");
    if (required)
      expect(channel.write).toHaveBeenCalledWith("private-password\n");
    else expect(channel.write).not.toHaveBeenCalled();
    channel.emit("close", 0);
    expect(await result).toBe("result");
  },
);
it("does not leak remote errors or passwords when sudo rejects authentication", async () => {
  const { client, channel } = commandClient();
  const result = sshCommand(client, "sudo-command", "", {
    marker: "prompt",
    password: "private-password",
  });
  channel.stderr.write("prompt");
  channel.stderr.write("private-password rejected: prompt");
  await expect(result).rejects.toThrow("admin");
  expect(channel.destroy).toHaveBeenCalled();
});
it("rejects a disconnected command instead of leaving setup hung", async () => {
  const { client } = commandClient();
  const result = sshCommand(client, "command");
  client.emit("close");
  await expect(result).rejects.toThrow("ssh");
});
