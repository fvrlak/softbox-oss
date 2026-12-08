// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { durableJson, updatePath } from "../../src/runner/updateState";
import { privateJson } from "../../src/harnesses/store";

const f = vi.hoisted(() => ({
  handler: undefined as any,
  mutation: vi.fn(async () => ({})),
  query: vi.fn(async () => null),
  status: vi.fn(async () => ({
    authenticated: true,
    revision: 1,
    models: ["test-model"],
  })),
  enrollment: vi.fn(async () => {}),
  next: vi.fn(async (): Promise<any> => null),
  job: vi.fn(),
}));
vi.mock("node:http", () => ({
  createServer: (handler: any) => {
    f.handler = handler;
    return { listen: vi.fn(), close: vi.fn(), on: vi.fn() };
  },
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    mutation = f.mutation;
    query = f.query;
  },
}));
vi.mock("../../src/runner/docker", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/runner/docker")>()),
  docker: vi.fn(async () => ""),
}));
vi.mock("../../src/hosted/runtimeLock", () => ({
  acquireRuntimeLock: async () => ({ close: vi.fn() }),
}));
vi.mock("../../src/harnesses/codex", () => ({
  CodexAdapter: class {
    id = "codex";
    status = f.status;
  },
}));
vi.mock("../../src/harnesses/registry", () => ({
  harnessAdapter: (_config: any, id: string) => ({ id, status: f.status }),
}));
vi.mock("../../src/harnesses/enrollment", () => ({
  CredentialEnrollment: class {
    busy = false;
    poll = f.enrollment;
  },
  machineEncryptionKey: async () => ({}),
}));
vi.mock("../../src/convex", () => ({
  ConvexRuntimeClient: class {
    getNextPendingJob = f.next;
  },
}));
vi.mock("../../src/build", () => ({
  LiveAppBundler: class {
    dispose = vi.fn();
  },
}));
vi.mock("../../src/jobs", () => ({ processJobById: f.job }));

let root = "";
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});
it("probes real connection status before candidate health and fences a pending claim across the drain boundary", async () => {
  root = await mkdtemp(join(tmpdir(), "runner-admission-"));
  for (const path of ["releases", "credentials", "metadata"])
    await mkdir(join(root, path));
  const url = "https://test.convex.cloud";
  await privateJson(join(root, "credentials/machine.json"), {
    token: `sbm1.${"a".repeat(64)}`,
    url,
    workspaceId: "workspace",
    machineId: "machine",
    protocolVersion: 1,
  });
  // JSON string is harmless whitespace/quotes to trim; use its exact bytes as the local capability.
  await privateJson(join(root, "credentials/gateway-token"), "local-token");
  let journal = {
    format: 1,
    phase: "probing",
    version: "7.0.1",
    message: "Probing",
    request: { revision: 1, choice: "now" },
  };
  await durableJson(updatePath(root, "journal"), journal);
  for (const name of [
    "CONVEX_URL",
    "SOFTBOX_MACHINE_CREDENTIAL_FILE",
    "SOFTBOX_WORKSPACE_ROOT",
  ])
    vi.stubEnv(name, process.env[name]);
  vi.spyOn(process, "once").mockImplementation(() => process);
  vi.useFakeTimers();
  const { serveRunner } = await import("../../src/runner/service");
  await serveRunner({
    format: 1,
    provider: "vps",
    root,
    runnerVersion: "7.0.1",
    toolchainImage: `sha256:${"b".repeat(64)}`,
    registryHosts: [],
    convexUrl: url,
    workspaceId: "workspace",
  });
  expect(f.status).toHaveBeenCalledTimes(3);
  expect(f.enrollment).not.toHaveBeenCalled();
  const heartbeat: any = f.mutation.mock.calls.find(
    (call: any) => call[0] === "machines:heartbeat",
  );
  expect(heartbeat[1].connections).toHaveLength(3);
  expect(
    heartbeat[1].connections.every((connection: any) => connection.ready),
  ).toBe(true);
  const response = { setHeader: vi.fn(), writeHead: vi.fn(), end: vi.fn() };
  await f.handler(
    {
      url: "/health",
      method: "GET",
      headers: { authorization: 'Bearer "local-token"' },
    },
    response,
  );
  expect(JSON.parse(response.end.mock.calls[0][0].toString())).toMatchObject({
    ready: true,
    drained: true,
  });
  await vi.advanceTimersByTimeAsync(1500);
  expect(f.next).not.toHaveBeenCalled();
  journal = { ...journal, phase: "done" };
  await durableJson(updatePath(root, "journal"), journal);
  let resolve: (job: any) => void = () => {};
  f.next.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await vi.advanceTimersByTimeAsync(1500);
  await vi.waitFor(() => expect(f.next).toHaveBeenCalledOnce());
  await durableJson(updatePath(root, "journal"), {
    ...journal,
    phase: "draining",
  });
  resolve({ _id: "queued-job" });
  await Promise.resolve();
  await Promise.resolve();
  expect(f.job).not.toHaveBeenCalled();
}, 15000);
