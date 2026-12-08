import ssh2 from "ssh2";
import type { Client } from "ssh2";
import { randomBytes } from "node:crypto";
import { vpsLogin, type VpsLogin } from "./vpsInput";

export class VpsSetupError extends Error {
  constructor(public code: string) {
    super(code);
  }
}
export const shellQuote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

// Connect only to validated literal public IPv4 addresses: no DNS rebinding or
// SSH-config/proxy-command evaluation. First-use trust is pinned before writes.
export async function connectVps(input: VpsLogin, expectedHostKey?: string) {
  const login = vpsLogin(input);
  const client = new ssh2.Client();
  let hostKey = "";
  await new Promise<void>((resolve, reject) => {
    let ready = false;
    const timer = setTimeout(() => fail(new VpsSetupError("ssh")), 25000);
    const fail = (error: Error) => {
      clearTimeout(timer);
      if (!ready) reject(error);
      client.destroy();
    };
    client.on("error", () =>
      fail(
        new VpsSetupError(
          expectedHostKey && hostKey && hostKey !== expectedHostKey
            ? "host-key"
            : "ssh",
        ),
      ),
    );
    client.once("close", () => {
      clearTimeout(timer);
      if (!ready) reject(new VpsSetupError("ssh"));
    });
    client.once("ready", () => {
      ready = true;
      clearTimeout(timer);
      resolve();
    });
    try {
      client.connect({
        host: login.host,
        port: login.port,
        username: login.username,
        ...(login.auth === "key"
          ? { privateKey: login.secret, passphrase: login.passphrase }
          : { password: login.secret }),
        readyTimeout: 20000,
        keepaliveInterval: 10000,
        keepaliveCountMax: 2,
        hostHash: "sha256",
        hostVerifier: (key: string) => {
          hostKey = key;
          return !expectedHostKey || key === expectedHostKey;
        },
      });
    } catch {
      fail(new VpsSetupError("ssh"));
    }
  });
  return {
    hostKey,
    close: () => client.end(),
    command: (command: string, input = "") => {
      if (login.username === "root")
        return sshCommand(client, `sh -c ${shellQuote(command)}`, input);
      if (login.auth === "key")
        return sshCommand(
          client,
          `sudo -n -- sh -c ${shellQuote(command)}`,
          input,
        );
      const marker = `softbox-${randomBytes(16).toString("hex")}`;
      return sshCommand(
        client,
        `sudo -k -S -p ${shellQuote(marker)} -- sh -c ${shellQuote(`printf '%s' '${marker}'; ${command}`)}`,
        input,
        { marker, password: login.secret },
      );
    },
  };
}
export async function sshCommand(
  client: Client,
  command: string,
  input = "",
  sudo?: { marker: string; password: string },
) {
  return new Promise<string>((resolve, reject) => {
    let output = "",
      finished = false;
    const done = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      client.off("close", closed);
      if (error) reject(error);
      else resolve(output.trim());
    };
    const closed = () => done(new VpsSetupError("ssh"));
    const timer = setTimeout(() => {
      done(new VpsSetupError("command"));
      client.destroy();
    }, 30000);
    client.once("close", closed);
    client.exec(command, (error, stream) => {
      if (error) return done(new VpsSetupError("command"));
      let authorized = !sudo,
        stderr = "",
        passwordSent = false;
      stream.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        if (!authorized && sudo && output.startsWith(sudo.marker)) {
          output = output.slice(sudo.marker.length);
          authorized = true;
          stream.end(input);
        }
        if (output.length > 256000) {
          done(new VpsSetupError("command"));
          stream.destroy();
        }
      });
      // Remote output can contain secrets. Never log it or pass stderr through.
      stream.stderr.on("data", (chunk: Buffer) => {
        if (!sudo || authorized) return;
        stderr = (stderr + chunk.toString()).slice(-256);
        if (stderr.includes(sudo.marker)) {
          stderr = "";
          if (passwordSent) {
            done(new VpsSetupError("admin"));
            stream.destroy();
          } else {
            passwordSent = true;
            stream.write(sudo.password + "\n");
          }
        }
      });
      stream.on("error", () => done(new VpsSetupError("command")));
      stream.on("close", (code: number) =>
        done(code === 0 ? undefined : new VpsSetupError("command")),
      );
      if (!sudo) stream.end(input);
    });
  });
}
