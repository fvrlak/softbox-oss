// @vitest-environment node
import { convexTest } from "convex-test";
import { ConvexError, jsonToConvex } from "convex/values";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "../../../convex/schema";
import handler from "../../../api/softbox";
import { decryptSecret } from "../../src/hosted/secrets";
import { charge } from "../../../convex/operationalLimits";
import { MINUTE } from "../../src/shared/operationalLimits";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  query: vi.fn(),
  mutation: vi.fn(),
  list: vi.fn(),
  next: vi.fn(),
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
    setAuth() {}
    query = mocks.query;
    mutation = mocks.mutation;
  },
}));
vi.mock("@daytona/sdk", () => ({
  Daytona: class {
    list = mocks.list;
  },
}));

const modules = import.meta.glob("../../../convex/**/*.ts");
let backend: ReturnType<typeof convexTest>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-05T12:00:00Z"));
  vi.stubEnv("SOFTBOX_CONNECTION_TOKEN", "server-token");
  vi.stubEnv(
    "SOFTBOX_CONNECTION_ENCRYPTION_KEY",
    Buffer.alloc(32, 1).toString("base64"),
  );
  backend = convexTest(schema, modules);
  const alice = backend.withIdentity({ subject: "alice" });
  mocks.auth.mockResolvedValue({
    accessToken: "alice-jwt",
    user: { id: "alice" },
  });
  mocks.query.mockImplementation((name, args) => alice.query(name, args));
  mocks.mutation.mockImplementation(async (name, args) => {
    try {
      return await alice.mutation(name, args);
    } catch (error) {
      // Match ConvexHttpClient's decoding of serialized server error data.
      if (error instanceof ConvexError && typeof error.data === "string")
        error.data = jsonToConvex(JSON.parse(error.data));
      throw error;
    }
  });
  mocks.list.mockReturnValue({ next: mocks.next });
  mocks.next.mockResolvedValue({ items: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function enroll() {
  let status = 0;
  let body: any;
  const res = {
    setHeader: vi.fn(),
    writeHead(code: number) {
      status = code;
      return res;
    },
    end(value: string) {
      body = JSON.parse(value);
    },
  };
  await handler(
    {
      url: "/api/connections",
      method: "POST",
      headers: {
        origin: "https://staging.softbox.ai",
        "content-type": "application/json",
      },
      body: { provider: "daytona", key: "alice-daytona-key" },
    } as any,
    res as any,
  );
  return { status, body, headers: res.setHeader };
}

it("validates and saves a new owner's Daytona key through the API before a workspace exists", async () => {
  expect(await enroll()).toMatchObject({ status: 200, body: { ok: true } });
  expect(mocks.list).toHaveBeenCalledExactlyOnceWith({ limit: 1 });
  const alice = backend.withIdentity({ subject: "alice" });
  expect(await alice.query("connections:status" as any, {})).toMatchObject({
    daytona: true,
    workspace: null,
  });
  const saved = await backend.run((ctx) =>
    ctx.db.query("connections").unique(),
  );
  expect(saved?.ownerId).toBe("alice");
  expect(saved?.encryptedSecret).not.toContain("alice-daytona-key");
  expect(
    decryptSecret(
      saved!.encryptedSecret,
      process.env.SOFTBOX_CONNECTION_ENCRYPTION_KEY!,
      { environment: "staging", ownerId: "alice", provider: "daytona" },
    ),
  ).toBe("alice-daytona-key");
  expect(
    await backend.run((ctx) => ctx.db.query("operationalUsage").collect()),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        workspaceId: "workspace:alice",
        key: "apiRequests/minute",
        value: 1,
      }),
      expect.objectContaining({
        workspaceId: "workspace:alice",
        key: "apiRequests/day",
        value: 1,
      }),
    ]),
  );
});

it("rate limits a new owner before calling Daytona or saving credentials", async () => {
  await backend.run((ctx) =>
    charge(
      { ...ctx, workspaceId: "workspace:alice" },
      "apiRequests",
      240,
      240,
      MINUTE,
    ),
  );
  const result = await enroll();
  expect(result.status).toBe(429);
  expect(result.headers).toHaveBeenCalledWith(
    "Retry-After",
    expect.any(String),
  );
  expect(mocks.list).not.toHaveBeenCalled();
  expect(
    await backend.run((ctx) => ctx.db.query("connections").collect()),
  ).toEqual([]);
});
