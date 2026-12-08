// @vitest-environment node
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { quitCodexForUpdate } from "../../src/runner/quitCodexForUpdate";
import { legacyCodexQuitScript } from "../../src/machines/legacyCodexQuit";
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "softbox-quit-"));
  await mkdir(join(root, "releases"));
});
afterEach(async () => rm(root, { recursive: true, force: true }));
async function journal(phase = "draining", revision = 3, choice = "now") {
  await writeFile(
    join(root, "releases/update-journal.json"),
    JSON.stringify({ format: 1, phase, request: { revision, choice } }),
  );
}
it("closes native sessions only for the current draining update", async () => {
  await journal();
  const close = vi.fn().mockResolvedValue(undefined);
  await expect(
    quitCodexForUpdate(root, { revision: 3 }, close),
  ).resolves.toEqual({ accepted: true });
  expect(close).toHaveBeenCalledTimes(1);
});
it.each(["scheduled", "switching", "probing", "rollback", "done", "failed"])(
  "does not close sessions during %s",
  async (phase) => {
    await journal(phase);
    const close = vi.fn();
    await expect(
      quitCodexForUpdate(root, { revision: 3 }, close),
    ).rejects.toThrow();
    expect(close).not.toHaveBeenCalled();
  },
);
it("rejects stale, cancelled, absent and malformed update requests", async () => {
  const close = vi.fn();
  await expect(
    quitCodexForUpdate(root, { revision: 3 }, close),
  ).rejects.toThrow();
  await journal("draining", 4);
  await expect(
    quitCodexForUpdate(root, { revision: 3 }, close),
  ).rejects.toThrow();
  await journal("draining", 3, "later");
  await expect(
    quitCodexForUpdate(root, { revision: 3 }, close),
  ).rejects.toThrow();
  for (const input of [{ revision: 0 }, { revision: 3, all: true }, {}])
    await expect(quitCodexForUpdate(root, input, close)).rejects.toThrow();
  expect(close).not.toHaveBeenCalled();
});

function legacy(
  options: { machineId?: string; phase?: string; revision?: number; cleanup?: boolean } = {},
) {
  const native = {
    State: { Running: true },
    Config: {
      Tty: true,
      Labels: { "ai.softbox.transient-root": "/softbox" },
      Cmd: [
        "/bin/sh",
        "softbox-codex-terminal",
        "/opt/softbox/node_modules/.bin/codex",
      ],
    },
    Mounts: [
      {
        Destination: "/workspace",
        Source: "/softbox/workspaces/crm",
        RW: true,
      },
    ],
  };
  const containers = {
    native,
    proxy: { ...native, Config: { ...native.Config, Tty: false, Cmd: ["node", "egress.mjs"] } },
    second: {
      ...native,
      Mounts: [
        {
          Destination: "/workspace",
          Source: "/softbox/workspaces/snake",
          RW: true,
        },
      ],
    },
    job: { ...native, Config: { ...native.Config, Tty: false } },
    backend: {
      ...native,
      Config: { ...native.Config, Cmd: ["node", "server.js"] },
    },
    other: {
      ...native,
      Config: {
        ...native.Config,
        Labels: { "ai.softbox.transient-root": "/other" },
      },
    },
    traversal: {
      ...native,
      Mounts: [
        {
          Destination: "/workspace",
          Source: "/softbox/workspaces/../../other",
          RW: true,
        },
      ],
    },
  };
  const removed = new Set<string>();
  const docker = vi.fn((_binary: string, args: string[]) => {
    const action = args[1];
    if (action === "ps") {
      const id = args.find(arg => arg.startsWith("id="))?.slice(3);
      return id ? removed.has(id) ? "" : id : Object.keys(containers).filter(id => !removed.has(id)).join("\n");
    }
    if (action === "inspect") {
      if (removed.has(args[2])) throw Error("No such container");
      return JSON.stringify([containers[args[2] as keyof typeof containers]]);
    }
    if (action === "kill") {
      if (options.cleanup && args[2] === "native") removed.add("proxy");
      return "";
    }
    throw Error("Unexpected command");
  });
  const context = {
    require: (name: string) =>
      name === "node:child_process"
        ? { execFileSync: docker }
        : {
            readFileSync: (path: string) =>
              JSON.stringify(
                path === "/etc/softbox/runner.json"
                  ? { root: "/softbox" }
                  : path === "/softbox/credentials/machine.json"
                    ? {
                        machineId: options.machineId ?? "machine",
                        workspaceId: "workspace",
                      }
                    : {
                        format: 1,
                        phase: options.phase ?? "draining",
                        request: {
                          revision: options.revision ?? 3,
                          choice: "now",
                        },
                      },
              ),
          },
    process: {
      env: { SOFTBOX_MACHINE_CREDENTIAL_FILE: "/identity" },
      stdout: { write: vi.fn() },
    },
  };
  return {
    docker,
    run: () =>
      runInNewContext(
        legacyCodexQuitScript("machine", "workspace", 3),
        context,
      ),
  };
}
it("legacy runner compatibility stops all native chats while preserving jobs and backends", () => {
  const { run, docker } = legacy();
  run();
  expect(
    docker.mock.calls
      .filter(([, args]) => args[1] === "kill")
      .map(([, args]) => args[2]),
  ).toEqual(["native", "second"]);
});
it("closes every chat when a preceding chat's cleanup removes its helper container", () => {
  const { run, docker } = legacy({ cleanup: true });
  expect(run).not.toThrow();
  expect(docker.mock.calls.filter(([, args]) => args[1] === "kill").map(([, args]) => args[2])).toEqual(["native", "second"]);
});
it.each([{ machineId: "other" }, { phase: "done" }, { revision: 4 }])(
  "legacy control refuses a changed target or update: %j",
  (options) => {
    const { run, docker } = legacy(options);
    expect(run).toThrow();
    expect(docker).not.toHaveBeenCalled();
  },
);
