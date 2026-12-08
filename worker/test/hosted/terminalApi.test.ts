// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { responseProof } from "../../src/machines/transport";
import handler from "../../../api/softbox";

const f = vi.hoisted(() => ({
  signedIn: true,
  choice: { harness: "codex", connectionRevision: 1 },
  query: vi.fn(),
  mutation: vi.fn(),
  route: vi.fn(),
  terminalUrl: vi.fn(),
  request: vi.fn(),
  forceQuit: vi.fn(),
  portableQuit: false,
  update: {} as any,
}));
vi.mock("../../src/hosted/workosSession", () => ({
  authConfig: () => ({
    origin: "https://staging.softbox.ai",
    environment: "staging",
  }),
  authenticate: async () =>
    f.signedIn ? { accessToken: "user-session", user: { id: "owner" } } : null,
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query = f.query;
    mutation = f.mutation;
  },
}));
vi.mock("../../src/shared/credentialEnvelope", () => ({
  keyFingerprint: async () => "fingerprint",
  sealCredential: async (_key: unknown, data: unknown) => JSON.stringify(data),
}));
vi.mock("../../src/hosted/secrets", () => ({
  decryptSecret: () => "server-infrastructure-key",
  encryptSecret: vi.fn(),
}));
vi.mock("../../src/machines/daytona", () => ({
  DaytonaMachineAdapter: class {
    static async connect() {
      return Object.assign(Object.create(this.prototype), { state: "started", route: f.route, terminalUrl: f.terminalUrl, forceQuitCodexForUpdate: f.forceQuit });
    }
  },
}));
vi.mock("../../src/machines/transport", async (original) => ({
  ...(await original<typeof import("../../src/machines/transport")>()),
  publicHttps: (...args: unknown[]) => f.request(...args),
}));
beforeEach(() => {
  vi.clearAllMocks();
  f.signedIn = true;
  f.choice = { harness: "codex", connectionRevision: 1 };
  f.portableQuit = false;
  f.update = { status: { state: "updating", revision: 4, message: "Waiting for active work to finish before restarting the runner." }, request: { revision: 4, choice: "now" } };
  f.forceQuit.mockResolvedValue({ accepted: true });
  f.query.mockImplementation(async (name) => name === "runnerUpdates:status" ? f.update : ({
    workspace: { execution: f.choice },
    machine: { _id: "machine", workspaceId: "workspace", provider: "daytona", providerRef: "sandbox", capabilities: { codexSessionControl: f.portableQuit } },
    encryptedSecret: "private",
  }));
  f.mutation.mockImplementation(async (name) =>
    name === "machineRouting:issue"
      ? {
          id: "grant",
          machineId: "machine",
          workspaceId: "workspace",
          publicKey: "{}",
          fingerprint: "fingerprint",
          expiresAt: Date.now() + 30_000,
        }
      : null,
  );
  f.route.mockResolvedValue({
    url: new URL("https://machine.example/__softbox/request"),
    headers: { "x-daytona-preview-token": "sandbox-wide-token" },
  });
  f.terminalUrl.mockResolvedValue(
    "wss://4173-signed-preview.example/__softbox/codex-terminal/socket",
  );
  f.request.mockImplementation(async (_url, _headers, _method, envelope) => {
    const body = Buffer.from(
      JSON.stringify({
        ticket: "a".repeat(64),
        sessionId: "session",
        expiresAt: Date.now() + 30_000,
      }),
    );
    return {
      status: 200,
      contentType: "application/json",
      body,
      proof: responseProof(
        JSON.parse(envelope).proof,
        200,
        "application/json",
        body,
      ),
    };
  });
});
async function call(
  input: object = { connectionRevision: 1, size: { cols: 80, rows: 24 } },
  options: { origin?: string; path?: string } = {},
) {
  const req = {
    method: "POST",
    url: options.path ?? "/__softbox/apps/app/codex-terminal",
    body: input,
    headers: {
      origin: options.origin ?? "https://staging.softbox.ai",
      "content-type": "application/json",
    },
  } as unknown as IncomingMessage;
  let status = 0,
    output = "";
  const res = {
    setHeader: vi.fn(),
    writeHead: (code: number) => {
      status = code;
    },
    end: (body: Buffer | string) => {
      output = body.toString();
    },
  } as unknown as ServerResponse;
  await handler(req, res);
  return { status, output, json: JSON.parse(output) };
}
it("issues app-scoped access through the existing encrypted grant and returns only signed browser access", async () => {
  const result = await call();
  expect(result.status).toBe(200);
  expect(result.json.url).toContain("wss://4173-signed-preview");
  expect(result.output).not.toMatch(
    /sandbox-wide-token|infrastructure-key|user-session/,
  );
  const envelope = JSON.parse(f.request.mock.calls[0][3]);
  expect(envelope.path).toBe("/__softbox/apps/app/codex-terminal");
  expect(JSON.parse(envelope.body)).toEqual({
    connectionRevision: 1,
    size: { cols: 80, rows: 24 },
    origin: "https://staging.softbox.ai",
  });
  expect(
    f.mutation.mock.calls.some(([name]) => name === "machineRouting:settle"),
  ).toBe(false);
});
it("rejects signed-out and cross-origin callers before creating terminal access", async () => {
  f.signedIn = false;
  expect((await call()).status).toBe(401);
  f.signedIn = true;
  expect(
    (await call(undefined, { origin: "https://other.example" })).status,
  ).toBe(403);
  expect(f.request).not.toHaveBeenCalled();
  expect(f.terminalUrl).not.toHaveBeenCalled();
});
it("rejects stale credentials and caller-supplied models or origins", async () => {
  expect(
    (await call({ connectionRevision: 2, size: { cols: 80, rows: 24 } }))
      .status,
  ).toBe(409);
  expect(
    (
      await call({
        connectionRevision: 1,
        size: { cols: 80, rows: 24 },
        model: "other",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call({
        connectionRevision: 1,
        size: { cols: 80, rows: 24 },
        origin: "https://other.example",
      })
    ).status,
  ).toBe(400);
  f.choice = { harness: "claude-code", connectionRevision: 1 };
  expect((await call()).status).toBe(409);
  expect(f.request).not.toHaveBeenCalled();
});
it("does not release a ticket or signed URL when app authorization fails", async () => {
  f.mutation.mockImplementation(async (name) => {
    if (name === "machineRouting:issue")
      throw Error("App machine access denied");
  });
  expect((await call()).status).toBe(400);
  expect(f.terminalUrl).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
});
const quitPath = { path: "/__softbox/quit-codex-for-update" };
it("unblocks an installed legacy Daytona runner using its exact machine identity", async () => {
  expect((await call({ revision: 4 }, quitPath)).json).toEqual({ accepted: true });
  expect(f.forceQuit).toHaveBeenCalledExactlyOnceWith("machine", "workspace", 4);
  expect(f.request).not.toHaveBeenCalled();
});
it("uses the encrypted machine grant for runners advertising portable session control", async () => {
  f.portableQuit = true;
  expect((await call({ revision: 4 }, quitPath)).status).toBe(200);
  const envelope = JSON.parse(f.request.mock.calls[0][3]);
  expect(envelope.path).toBe(quitPath.path);
  expect(JSON.parse(envelope.body)).toEqual({ revision: 4 });
  expect(f.forceQuit).not.toHaveBeenCalled();
});
it.each([false, true])("accepts the deployed rewrite URL for force quit (portable=%s)", async (portable) => {
  f.portableQuit = portable;
  const result = await call({ revision: 4 }, { path: quitPath.path + "?path=quit-codex-for-update" });
  expect(result.status).toBe(200);
  if (portable) {
    const envelope = JSON.parse(f.request.mock.calls[0][3]);
    expect(envelope.path).toBe(quitPath.path);
    expect(JSON.parse(envelope.body)).toEqual({ revision: 4 });
  } else {
    expect(f.forceQuit).toHaveBeenCalledExactlyOnceWith("machine", "workspace", 4);
  }
});
it.each([
  "path=other", "path=quit-codex-for-update&path=quit-codex-for-update",
  "path=quit-codex-for-update&revision=999", "machineId=other",
])("rejects extra or mismatched query input before force quit: %s", async (query) => {
  const result = await call({ revision: 4 }, { path: quitPath.path + "?" + query });
  expect(result.status).toBe(400);
  expect(result.json.error).toBe("Invalid update request.");
  expect(f.forceQuit).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
});
it("requires a signed-in same-origin owner and a matching update still waiting for work", async () => {
  f.signedIn = false;
  expect((await call({ revision: 4 }, quitPath)).status).toBe(401);
  f.signedIn = true;
  expect((await call({ revision: 4 }, { ...quitPath, origin: "https://other.example" })).status).toBe(403);
  expect((await call({ revision: 3 }, quitPath)).status).toBe(409);
  f.update.status.message = "Checking the new runner";
  expect((await call({ revision: 4 }, quitPath)).status).toBe(409);
  expect(f.forceQuit).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
});
it("keeps provider failures private and permits a retry", async () => {
  f.forceQuit.mockRejectedValueOnce(Error("private-provider-key"));
  const result = await call({ revision: 4 }, quitPath);
  expect(result.status).toBe(503);
  expect(result.output).not.toContain("private-provider-key");
  expect((await call({ revision: 4 }, quitPath)).status).toBe(200);
});

it("requires an updated runner and the selected OpenCode connection for its terminal", async () => {
  const options = { path: "/__softbox/apps/app/opencode-terminal" };
  f.choice = { harness: "opencode", connectionRevision: 1 };
  const legacy = await call(undefined, options);
  expect(legacy.status).toBe(409);
  expect(legacy.json.error).toContain("Update your machine runner");
  expect(f.request).not.toHaveBeenCalled();
  const base = f.query.getMockImplementation()!;
  f.query.mockImplementation(async (...args: any[]) => {
    const value = await (base as any)(...args);
    value.machine.capabilities.opencodeTerminal = true;
    return value;
  });
  const current = await call(undefined, options);
  expect(current.status).toBe(200);
  expect(f.terminalUrl).toHaveBeenCalledWith("opencode");
  f.choice = { harness: "codex", connectionRevision: 1 };
  expect((await call(undefined, options)).status).toBe(409);
});
