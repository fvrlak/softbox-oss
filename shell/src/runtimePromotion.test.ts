import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { isolatedFrame } from "./runtimeFrame";
import { useLiveAppRuntime } from "./runtime";
vi.mock("./runtimeFrame", () => ({ isolatedFrame: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("ends preview immediately when backend activation fails and preserves the active mount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stateJson = JSON.stringify({
    camera: { position: { x: 0, y: 0, z: 0 }, fov: 45 },
    objects: [],
    selectedObjectId: null,
  });
  const version = (n: number) => ({
    _id: `v${n}`,
    appId: "app_test",
    versionNumber: n,
    status: n === 1 ? ("active" as const) : ("ready" as const),
    manifestUrl: `/artifacts/apps/app_test/v${n}/manifest.json`,
    stateJson,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({
        appId: "app_test",
        version: url.includes("/v1/") ? 1 : 2,
        entryUrl: "/artifacts/apps/app_test/shared/entry.js",
        chunkBaseUrl: "/artifacts/apps/app_test/shared/",
        cssUrls: [],
        createdAt: 1,
        stateSchemaVersion: 1,
        stateJson,
        backend: { contractVersion: 1, digest: "a".repeat(64) },
      }),
    })),
  );
  const activeUnmount = vi.fn(),
    previewUnmount = vi.fn();
  vi.mocked(isolatedFrame).mockImplementation(async (args) => {
    args.reportHealthy();
    return {
      versionId: args.versionId,
      layer: args.layer,
      frame: document.createElement("iframe"),
      unmount: args.preview ? previewUnmount : activeUnmount,
    };
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(document.createElement("div"));
  const failure = "Automatic promotion requires additive migrations";
  const options = {
    appId: "app_test",
    activeVersion: version(1),
    nextReadyVersion: null as ReturnType<typeof version> | null,
    publishState: vi.fn(),
    activateVersion: vi.fn().mockRejectedValue(new Error(failure)),
    reportRuntimeError: vi.fn(),
    recordPipelineStageForVersion: vi.fn(),
  };
  function Harness() {
    useLiveAppRuntime({ current: host }, options);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await vi.waitFor(() => expect(isolatedFrame).toHaveBeenCalledTimes(1));
    options.nextReadyVersion = version(2);
    await act(async () => root.render(createElement(Harness)));
    await vi.waitFor(() =>
      expect(options.recordPipelineStageForVersion).toHaveBeenCalledWith({
        versionId: "v2",
        key: "preview",
        status: "failed",
        detail: failure,
      }),
    );
    expect(options.reportRuntimeError).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: undefined, message: failure }),
    );
    expect(previewUnmount).toHaveBeenCalled();
    expect(activeUnmount).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["manifest", "asset"])(
  "retries temporary %s unavailability without rejecting the candidate",
  async (failureAt) => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { ArtifactTemporarilyUnavailable } = await import("./artifactFetch");
    const stateJson = JSON.stringify({
      camera: { position: { x: 0, y: 0, z: 0 }, fov: 45 },
      objects: [],
      selectedObjectId: null,
    });
    const version = {
      _id: "v2",
      appId: "app_test",
      versionNumber: 2,
      status: "ready" as const,
      manifestUrl: "/artifacts/apps/app_test/v2/manifest.json",
      stateJson,
    };
    let failed = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (failureAt === "manifest" && !failed) {
          failed = true;
          return { ok: false, status: 503 };
        }
        return {
          ok: true,
          json: async () => ({
            appId: "app_test",
            version: 2,
            entryUrl: "/artifacts/apps/app_test/shared/entry.js",
            chunkBaseUrl: "/artifacts/apps/app_test/shared/",
            cssUrls: [],
            createdAt: 1,
            stateSchemaVersion: 1,
            stateJson,
          }),
        };
      }),
    );
    vi.mocked(isolatedFrame).mockImplementation(async (args) => {
      if (failureAt === "asset" && !failed) {
        failed = true;
        throw new ArtifactTemporarilyUnavailable("Waiting");
      }
      args.reportHealthy();
      return {
        versionId: args.versionId,
        layer: args.layer,
        frame: document.createElement("iframe"),
        unmount: vi.fn(),
      };
    });
    const host = document.createElement("div"),
      root = createRoot(document.createElement("div"));
    const options = {
      appId: "app_test",
      activeVersion: null,
      nextReadyVersion: version,
      runnerUpdating: true,
      publishState: vi.fn(),
      activateVersion: vi.fn(),
      reportRuntimeError: vi.fn(),
      recordPipelineStageForVersion: vi.fn(),
    };
    const hostRef = { current: host };
    function Harness() {
      useLiveAppRuntime(hostRef, options);
      return null;
    }
    try {
      await act(async () => root.render(createElement(Harness)));
      expect(fetch).not.toHaveBeenCalled();
      options.runnerUpdating = false;
      await act(async () => root.render(createElement(Harness)));
      expect(options.activateVersion).not.toHaveBeenCalled();
      expect(options.reportRuntimeError).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(options.activateVersion).toHaveBeenCalledWith("v2");
      expect(options.reportRuntimeError).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
    }
  },
);

it("does not reject a candidate when its pending manifest fails after an update interrupts preview", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stateJson = JSON.stringify({
    camera: { position: { x: 0, y: 0, z: 0 }, fov: 45 },
    objects: [],
    selectedObjectId: null,
  });
  let resolveFetch!: (value: unknown) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    ),
  );
  const root = createRoot(document.createElement("div")),
    hostRef = { current: document.createElement("div") };
  const options = {
    appId: "app_test",
    activeVersion: null,
    nextReadyVersion: {
      _id: "v2",
      appId: "app_test",
      versionNumber: 2,
      status: "ready" as const,
      manifestUrl: "/artifacts/apps/app_test/v2/manifest.json",
      stateJson,
    },
    runnerUpdating: false,
    publishState: vi.fn(),
    activateVersion: vi.fn(),
    reportRuntimeError: vi.fn(),
    recordPipelineStageForVersion: vi.fn(),
  };
  function Harness() {
    useLiveAppRuntime(hostRef, options);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    options.runnerUpdating = true;
    await act(async () => root.render(createElement(Harness)));
    await act(async () => resolveFetch({ ok: false, status: 503 }));
    expect(options.reportRuntimeError).not.toHaveBeenCalled();
    expect(options.activateVersion).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("retries an interrupted active app load without failing its version", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stateJson = JSON.stringify({
    camera: { position: { x: 0, y: 0, z: 0 }, fov: 45 },
    objects: [],
    selectedObjectId: null,
  });
  const version = {
    _id: "v1",
    appId: "app_test",
    versionNumber: 1,
    status: "active" as const,
    manifestUrl: "/artifacts/apps/app_test/v1/manifest.json",
    stateJson,
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValue({
        ok: true,
        json: async () => ({
          appId: "app_test",
          version: 1,
          entryUrl: "/artifacts/apps/app_test/shared/entry.js",
          chunkBaseUrl: "/artifacts/apps/app_test/shared/",
          cssUrls: [],
          createdAt: 1,
          stateSchemaVersion: 1,
          stateJson,
        }),
      }),
  );
  vi.mocked(isolatedFrame).mockImplementation(async (args) => ({
    versionId: args.versionId,
    layer: args.layer,
    frame: document.createElement("iframe"),
    unmount: vi.fn(),
  }));
  const options = {
    appId: "app_test",
    activeVersion: version,
    nextReadyVersion: null,
    publishState: vi.fn(),
    activateVersion: vi.fn(),
    reportRuntimeError: vi.fn(),
    recordPipelineStageForVersion: vi.fn(),
  };
  const root = createRoot(document.createElement("div")),
    hostRef = { current: document.createElement("div") };
  function Harness() {
    useLiveAppRuntime(hostRef, options);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    expect(options.reportRuntimeError).not.toHaveBeenCalled();
    expect(isolatedFrame).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(isolatedFrame).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: "v1" }),
    );
    expect(options.reportRuntimeError).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});
