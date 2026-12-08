// @vitest-environment node
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import handler from "../../../api/softbox";
import { encryptSecret } from "../../src/hosted/secrets";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  query: vi.fn(),
  mutation: vi.fn(),
  setAuth: vi.fn(),
  get: vi.fn(),
  metrics: vi.fn(),
  start: vi.fn(),
}));
vi.mock("../../src/hosted/workosSession.js", () => ({
  authenticate: mocks.auth,
  authConfig: () => ({
    environment: "staging",
    origin: "https://staging.softbox.ai",
  }),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth = mocks.setAuth;
    query = mocks.query;
    mutation = mocks.mutation;
  },
}));
vi.mock("@daytona/sdk", () => ({
  Daytona: class {
    get = mocks.get;
  },
}));
const metrics = {
  cpuCount: 2,
  cpuUsedPct: 73.2,
  memTotal: 4294967296,
  memUsed: 2000000000,
  memCache: 1234,
  diskTotal: 10737418240,
  diskUsed: 3000000000,
  timestamp: new Date("2026-09-18T04:00:00Z"),
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "token");
  vi.stubEnv(
    "SOFTBOX_CONNECTION_ENCRYPTION_KEY",
    Buffer.alloc(32, 1).toString("base64"),
  );
  mocks.auth.mockResolvedValue({
    accessToken: "alice-jwt",
    user: { id: "alice" },
  });
  mocks.query.mockImplementation(async (name) =>
    name === "system:status"
      ? { jobs: [], truncated: false }
      : {
          workspace: { sandboxId: "alice-sandbox" },
          machine: { provider: "daytona", providerRef: "alice-sandbox" },
          encryptedSecret: encryptSecret(
            "alice-daytona-key",
            process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!,
            { environment: "staging", ownerId: "alice", provider: "daytona" },
          ),
        },
  );
  mocks.metrics.mockResolvedValue(metrics);
  mocks.get.mockResolvedValue({
    state: "started",
    getMetricsLatest: mocks.metrics,
    start: mocks.start,
  });
});
afterEach(() => vi.unstubAllEnvs());
async function request(method = "GET") {
  let status = 0,
    body: any;
  const res = {
    setHeader: vi.fn(),
    writeHead: (code: number) => {
      status = code;
      return res;
    },
    end: (text: string) => {
      body = JSON.parse(text);
    },
  };
  await handler(
    {
      method,
      url: "/__softbox/performance?sandboxId=foreign",
      headers: { origin: "https://staging.softbox.ai" },
    } as any,
    res as any,
  );
  return { status, body, headers: res.setHeader };
}
it("requires authentication and uses only the owner's sandbox, disabling caching", async () => {
  mocks.auth.mockResolvedValueOnce(null);
  expect((await request()).status).toBe(401);
  expect(mocks.get).not.toHaveBeenCalled();
  const result = await request();
  expect(result.status).toBe(200);
  expect(result.body.sample).toMatchObject({
    cpuPercent: 73.2,
    cpuCores: 2,
    memoryTotal: 4294967296,
    sampledAt: metrics.timestamp.toISOString(),
  });
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith("alice-sandbox");
  expect(mocks.setAuth).toHaveBeenCalledWith("alice-jwt");
  expect(result.headers).toHaveBeenCalledWith("Cache-Control", "no-store");
});
it("never wakes a stopped sandbox and rejects writes", async () => {
  mocks.get.mockResolvedValue({
    state: "stopped",
    getMetricsLatest: mocks.metrics,
    start: mocks.start,
  });
  expect((await request()).status).toBe(503);
  expect(mocks.metrics).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect((await request("POST")).status).toBe(405);
});
it("sanitizes provider failures and can show metrics while job status is unavailable", async () => {
  mocks.metrics.mockRejectedValueOnce(new Error("Authorization: private-key"));
  const failed = await request();
  expect(failed.status).toBe(503);
  expect(JSON.stringify(failed.body)).not.toContain("private-key");
  const query = mocks.query.getMockImplementation()!;
  mocks.query.mockImplementation((name, ...args) =>
    name === "system:status"
      ? Promise.reject(new Error("offline"))
      : query(name, ...args),
  );
  const partial = await request();
  expect(partial.status).toBe(200);
  expect(partial.body.jobs).toBeNull();
});
it("returns a retryable limit response before contacting the machine", async () => {
  const { ConvexError } = await import("convex/values");
  mocks.mutation.mockRejectedValue(new ConvexError({ code: "WORKSPACE_LIMIT", key: "metrics/minute", retryAt: Date.now() + 60_000 }));
  const result = await request();
  expect(result.status).toBe(429);
  expect(result.headers).toHaveBeenCalledWith("Retry-After", expect.any(String));
  expect(mocks.get).not.toHaveBeenCalled();
});

it("reports unsupported VPS metrics explicitly without contacting Daytona", async () => {
  mocks.query.mockResolvedValue({ machine: { provider: "vps", endpoint: "https://fixture.example" } });
  const result = await request();
  expect(result.status).toBe(501);
  expect(result.body.error).toBe("Live performance metrics are not supported on VPS machines.");
  expect(mocks.get).not.toHaveBeenCalled();
});
