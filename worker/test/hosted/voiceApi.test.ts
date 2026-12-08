// @vitest-environment node
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import handler from "../../../api/softbox";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  query: vi.fn(),
  mutation: vi.fn(),
  setAuth: vi.fn(),
  route: vi.fn(),
}));
vi.mock("../../src/hosted/workosSession.js", () => ({
  authenticate: mocks.auth,
  authConfig: () => ({
    origin: "https://staging.softbox.ai",
    environment: "staging",
  }),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth = mocks.setAuth;
    query = mocks.query;
    mutation = mocks.mutation;
  },
}));
vi.mock("../../src/hosted/voice.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/hosted/voice")>()),
  routeVoiceCommand: mocks.route,
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server-token");
  vi.stubEnv(
    "SOFTBOX_CONNECTION_ENCRYPTION_KEY",
    Buffer.alloc(32, 1).toString("base64"),
  );
  mocks.auth.mockResolvedValue({
    accessToken: "owner-jwt",
    user: { id: "alice" },
  });
  mocks.query.mockRejectedValue(new Error("Pair a machine first"));
  mocks.route.mockResolvedValue({
    kind: "action",
    command: { action: "close_app", appId: "snake" },
  });
});
afterEach(() => vi.unstubAllEnvs());
async function request(
  body: unknown = {
    transcript: "close this app",
    shellId: "shell",
    focusedAppId: "snake",
  },
  origin = "https://staging.softbox.ai",
) {
  let status = 0;
  let data: any;
  const res = {
    setHeader: vi.fn(),
    writeHead: (code: number) => {
      status = code;
      return res;
    },
    end: (value: string) => {
      data = JSON.parse(value);
    },
  };
  await handler(
    {
      url: "/api/voice/command",
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body,
    } as any,
    res as any,
  );
  return { status, data };
}
it("requires authentication and same-origin POST before invoking Jev", async () => {
  expect((await request(undefined, "https://evil.example")).status).toBe(403);
  mocks.auth.mockResolvedValue(null);
  expect((await request()).status).toBe(401);
  expect(mocks.route).not.toHaveBeenCalled();
});
it("requires a paired machine instead of reading hosted voice credentials", async () => {
  expect((await request()).status).toBe(400);
  expect(mocks.query).toHaveBeenCalledWith("connections:serverConnection", {
    provider: "daytona",
    token: "server-token",
  });
  expect(mocks.route).not.toHaveBeenCalled();
});
