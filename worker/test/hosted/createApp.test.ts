// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAppHandler } from "../../src/hosted/createApp";

const mocks = vi.hoisted(() => ({
  mutation: vi.fn(),
  query: vi.fn(),
  spawn: vi.fn(),
  generate: vi.fn(),
  scaffold: vi.fn(),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    mutation = mocks.mutation;
    query = mocks.query;
  },
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("../../src/generateAppIcon", () => ({
  generateAppIcon: mocks.generate,
}));
vi.mock("../../src/sqliteStarter", () => ({
  scaffoldSqliteStarter: mocks.scaffold,
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it.each([
  { iconDescription: "A gold coin", expected: "A gold coin" },
  { description: "A legacy icon brief", expected: "A legacy icon brief" },
  { expected: "Choose an icon inspired by the app name." },
])(
  "generates before the first seed, without submitting a Codex job: $expected",
  async ({ expected, ...input }) => {
    vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
    vi.stubEnv("SOFTBOX_WORKSPACE_ROOT", "");
    const root = await mkdtemp(join(tmpdir(), "softbox-create-icon-"));
    let finishImage!: () => void;
    mocks.generate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishImage = resolve;
        }),
    );
    mocks.scaffold.mockResolvedValue(join(root, "apps/notes"));
    mocks.spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
      });
      queueMicrotask(() => child.emit("exit", 0));
      return child;
    });
    try {
      const handler = createAppHandler(root, join(root, "create.log"));
      const pending = await handler({ name: "Notes", ...input });
      expect(pending.pending).toBe(true);
      await vi.waitFor(() => expect(mocks.generate).toHaveBeenCalledOnce());
      expect(mocks.spawn).not.toHaveBeenCalled();
      expect(await handler({ operationId: pending.operationId })).toMatchObject(
        {
          ...pending,
          appId: expect.any(String),
        },
      );
      await expect(handler({ name: "Another" })).rejects.toThrow("Another app");
      expect(mocks.generate.mock.calls[0][0]).toMatchObject({
        brief: expected,
        name: "Notes",
        appRoot: join(root, "apps/notes"),
      });
      finishImage();
      await vi.waitFor(async () =>
        expect(
          await handler({ operationId: pending.operationId }),
        ).toMatchObject({ ok: true, pending: false }),
      );
      expect(mocks.spawn).toHaveBeenCalledOnce();
      expect(mocks.mutation.mock.calls.map(([name]) => name)).toEqual([
        "deployment:beginCreate",
        "apps:updateAppMetadata",
        "deployment:endCreate",
      ]);
      expect(mocks.mutation.mock.calls[1][1]).not.toHaveProperty("description");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
it("reports image errors without seeding, releases the lock and allows retry", async () => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "staging");
  const root = await mkdtemp(join(tmpdir(), "softbox-create-error-"));
  mocks.generate.mockRejectedValue(
    new Error("Save an OpenAI API key in Connections."),
  );
  try {
    const handler = createAppHandler(root, join(root, "create.log"));
    const pending = await handler({ name: "Notes" });
    await vi.waitFor(async () =>
      expect(await handler({ operationId: pending.operationId })).toMatchObject(
        { ok: false, error: "Save an OpenAI API key in Connections." },
      ),
    );
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.mutation.mock.calls.map(([name]) => name)).toEqual([
      "deployment:beginCreate",
      "deployment:endCreate",
    ]);
    expect((await handler({ name: "Notes" })).pending).toBe(true);
    await vi.waitFor(() => expect(mocks.generate).toHaveBeenCalledTimes(2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("leaves already registered apps alone on a repeated creation request", async () => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "");
  const root = await mkdtemp(join(tmpdir(), "softbox-create-existing-"));
  mocks.query.mockResolvedValue({ name: "Notes", slug: "notes" });
  try {
    const handler = createAppHandler(root, join(root, "create.log"));
    const pending = await handler({ name: "Notes" });
    await vi.waitFor(async () =>
      expect(await handler({ operationId: pending.operationId })).toMatchObject(
        { ok: true, pending: false },
      ),
    );
    expect(mocks.scaffold).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("exposes the generated icon while the first build runs and can omit it on later polls", async () => {
  vi.stubEnv("SOFTBOX_ENVIRONMENT", "");
  const root = await mkdtemp(join(tmpdir(), "softbox-create-preview-"));
  const preview = "data:image/png;base64,cHJldmlldw==";
  mocks.generate.mockResolvedValue(preview);
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  mocks.spawn.mockReturnValue(child);
  try {
    const handler = createAppHandler(root, join(root, "create.log"));
    const pending = await handler({ name: "Notes" });
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
    expect(await handler({ operationId: pending.operationId })).toMatchObject({
      pending: true,
      appId: expect.any(String),
      iconSrc: preview,
    });
    expect(
      await handler({ operationId: pending.operationId, includeIcon: false }),
    ).not.toHaveProperty("iconSrc");
    child.emit("exit", 0);
    await vi.waitFor(async () =>
      expect(await handler({ operationId: pending.operationId })).toMatchObject(
        { pending: false, iconSrc: preview },
      ),
    );
  } finally {
    child.emit("exit", 0);
    await rm(root, { recursive: true, force: true });
  }
});
