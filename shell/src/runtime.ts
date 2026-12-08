import { isolatedFrame } from "./runtimeFrame";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ArtifactTemporarilyUnavailable, fetchArtifact } from "./artifactFetch";
import { liveManifestSchema, type LiveManifest } from "@shared/manifest";
import {
  liveAppStateSchema,
  type LiveAppState,
  type RuntimeErrorPayload,
} from "@shared/liveApp";

type VersionRecord = {
  _id: string;
  appId: string;
  versionNumber: number;
  status: "ready" | "active" | "failed";
  manifestUrl: string;
  stateJson: string;
};

type RuntimeOptions = {
  appId: string;
  activeVersion: VersionRecord | null;
  nextReadyVersion: VersionRecord | null;
  runnerUpdating?: boolean;
  onMountTransitionChange?(isTransitioning: boolean): void;
  publishState(state: LiveAppState): Promise<void>;
  activateVersion(versionId: string): Promise<void>;
  reportRuntimeError(args: {
    versionId?: string;
    message: string;
    stack?: string;
  }): Promise<void>;
  recordPipelineStageForVersion(args: {
    versionId: string;
    key: string;
    status: "running" | "completed" | "failed";
    detail?: string;
  }): Promise<void>;
};

type MountedLayer = {
  versionId: string;
  layer: HTMLDivElement;
  frame: HTMLIFrameElement;
  unmount(): Promise<void>;
};

type PublishedStateSnapshot = {
  versionId: string;
  state: LiveAppState;
};

export const SOFTBOX_RUNTIME_FRAME_SELECTOR =
  'iframe[data-softbox-runtime-frame="true"]';
export const SOFTBOX_APP_ROOT_SELECTOR = '[data-softbox-app-root="true"]';
const clearActiveCss = () => {};
const mountVersionInLayer = isolatedFrame;

export async function loadManifest(
  manifestUrl: string,
  expected?: { appId: string; versionNumber: number },
) {
  if (
    expected &&
    manifestUrl !==
      `/artifacts/apps/${expected.appId}/v${expected.versionNumber}/manifest.json`
  )
    throw new Error("Invalid manifest location");
  console.info("[shell] loading manifest", manifestUrl);
  const response = await fetchArtifact(manifestUrl, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Failed to load manifest: ${response.status}`);
  }
  return liveManifestSchema.parse(await response.json());
}

function ensureLayer(parent: HTMLDivElement, name: string) {
  let layer = parent.querySelector<HTMLDivElement>(`[data-layer="${name}"]`);
  if (layer) {
    return layer;
  }
  layer = document.createElement("div");
  layer.dataset.layer = name;
  layer.className = "runtime-layer";
  parent.appendChild(layer);
  return layer;
}

function notifyViewportChange() {
  requestAnimationFrame(() => {
    window.dispatchEvent(new Event("resize"));
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
  });
}

export function shouldLoadCandidateVersion(args: {
  activeVersion: VersionRecord | null;
  nextReadyVersion: VersionRecord | null;
  previewVersionId: string | null;
}): boolean {
  const { activeVersion, nextReadyVersion, previewVersionId } = args;
  if (!nextReadyVersion) {
    return false;
  }
  if (
    activeVersion &&
    nextReadyVersion.versionNumber <= activeVersion.versionNumber
  ) {
    return false;
  }
  return previewVersionId !== nextReadyVersion._id;
}

export function useLiveAppRuntime(
  hostRef: RefObject<HTMLDivElement | null>,
  options: RuntimeOptions,
) {
  const activeMountRef = useRef<MountedLayer | null>(null);
  const previewVersionRef = useRef<string | null>(null);
  const [previewRetry, setPreviewRetry] = useState(0);
  const [activeRetry, setActiveRetry] = useState(0);
  const previousAppIdRef = useRef<string | null>(null);
  const publishedStateRef = useRef<PublishedStateSnapshot | null>(null);
  const publishStateRef = useRef(options.publishState);
  const activateVersionRef = useRef(options.activateVersion);
  const reportRuntimeErrorRef = useRef(options.reportRuntimeError);
  const recordPipelineStageForVersionRef = useRef(
    options.recordPipelineStageForVersion,
  );
  const mountTransitionRef = useRef(options.onMountTransitionChange);
  const {
    appId,
    activeVersion,
    nextReadyVersion,
    runnerUpdating = false,
  } = options;
  const activeVersionId = activeVersion?._id ?? null;
  const activeVersionManifestUrl = activeVersion?.manifestUrl ?? null;
  const activeVersionStateJson = activeVersion?.stateJson ?? null;
  const nextReadyVersionId = nextReadyVersion?._id ?? null;
  const previewEffectVersionId =
    previewVersionRef.current ?? nextReadyVersionId;

  useEffect(() => {
    publishStateRef.current = options.publishState;
    activateVersionRef.current = options.activateVersion;
    reportRuntimeErrorRef.current = options.reportRuntimeError;
    recordPipelineStageForVersionRef.current =
      options.recordPipelineStageForVersion;
    mountTransitionRef.current = options.onMountTransitionChange;
  }, [
    options.activateVersion,
    options.onMountTransitionChange,
    options.publishState,
    options.recordPipelineStageForVersion,
    options.reportRuntimeError,
  ]);

  useEffect(() => {
    return () => {
      const currentMount = activeMountRef.current;
      activeMountRef.current = null;
      if (currentMount) {
        void currentMount.unmount();
      }
      previewVersionRef.current = null;
      publishedStateRef.current = null;
      clearActiveCss();
    };
  }, []);

  useEffect(() => {
    const previousAppId = previousAppIdRef.current;
    previousAppIdRef.current = appId;
    if (!previousAppId || previousAppId === appId) {
      return;
    }
  }, [appId, hostRef]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    let cancelled = false;
    let mountingLayer: MountedLayer | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      if (!activeVersion) {
        mountTransitionRef.current?.(false);
        publishedStateRef.current = null;
        clearActiveCss();
        const currentMount = activeMountRef.current;
        activeMountRef.current = null;
        if (currentMount) {
          await currentMount.unmount();
        }
        host.innerHTML = "";
        return;
      }

      if (previewVersionRef.current === activeVersion._id) {
        return;
      }

      const publishedState =
        publishedStateRef.current?.versionId === activeVersion._id
          ? publishedStateRef.current.state
          : null;
      const baseState =
        publishedState ??
        liveAppStateSchema.parse(JSON.parse(activeVersion.stateJson));
      const initialState = baseState;

      if (activeMountRef.current?.versionId === activeVersion._id) {
        return;
      }

      const activeLayer = ensureLayer(host, "active");
      mountTransitionRef.current?.(true);
      const manifest = await loadManifest(
        activeVersion.manifestUrl,
        activeVersion,
      );
      if (
        manifest.appId !== activeVersion.appId ||
        manifest.version !== activeVersion.versionNumber
      )
        throw new Error("Manifest identity mismatch");
      const existingActive = activeMountRef.current;

      if (cancelled) {
        return;
      }

      clearActiveCss();
      activeMountRef.current = null;
      if (existingActive) {
        await Promise.resolve(existingActive.unmount()).catch(() => undefined);
      }

      mountingLayer = await mountVersionInLayer({
        layer: activeLayer,
        versionId: activeVersion._id,
        manifest,
        initialState,
        publishState: (state) => {
          publishedStateRef.current = {
            versionId: activeVersion._id,
            state,
          };
          void publishStateRef.current(state);
        },
        reportHealthy: () => {
          // Active version is already promoted.
        },
        reportError: (error) => {
          void reportRuntimeErrorRef.current({
            versionId: activeVersion._id,
            message: error.message,
            stack: error.stack,
          });
        },
      });

      if (cancelled) {
        await mountingLayer.unmount();
        mountingLayer = null;
        return;
      }

      notifyViewportChange();
      console.info(
        "[shell] mounted active version",
        activeVersion.versionNumber,
      );

      activeMountRef.current = mountingLayer;
      mountingLayer = null;
      publishedStateRef.current = {
        versionId: activeVersion._id,
        state: initialState,
      };
      mountTransitionRef.current?.(false);
    })().catch((error) => {
      if (cancelled) return;
      mountTransitionRef.current?.(false);
      if (error instanceof ArtifactTemporarilyUnavailable) {
        retryTimer = setTimeout(
          () => setActiveRetry((value) => value + 1),
          5000,
        );
        return;
      }
      void reportRuntimeErrorRef.current({
        versionId: activeVersion?._id,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    });

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      if (mountingLayer) {
        void mountingLayer.unmount();
      }
    };
  }, [
    activeVersionId,
    activeVersionManifestUrl,
    activeVersionStateJson,
    activeRetry,
    hostRef,
  ]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    if (
      runnerUpdating ||
      !shouldLoadCandidateVersion({
        activeVersion,
        nextReadyVersion,
        previewVersionId: previewVersionRef.current,
      })
    ) {
      return;
    }

    previewVersionRef.current = nextReadyVersion!._id;
    let cancelled = false;
    let previewMount: MountedLayer | null = null;
    let promotedMount: MountedLayer | null = null;
    let backendActivationStarted = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      const activeLayer = ensureLayer(host, "active");
      const previewLayer = ensureLayer(host, "preview");
      const version = nextReadyVersion!;
      mountTransitionRef.current?.(true);
      const manifest = await loadManifest(version.manifestUrl, version);
      if (cancelled) return;
      if (
        manifest.appId !== appId ||
        manifest.version !== version.versionNumber
      )
        throw new Error("Candidate identity mismatch");
      const initialState = liveAppStateSchema.parse(
        JSON.parse(version.stateJson),
      );

      let healthTimer: ReturnType<typeof setTimeout> | undefined;
      let healthy = () => {};
      let unhealthy = (_error: Error) => {};
      const health = new Promise<void>((resolve, reject) => {
        healthy = resolve;
        unhealthy = reject;
        healthTimer = setTimeout(
          () => reject(new Error("Candidate app health timed out")),
          20000,
        );
      });
      void health.catch(() => {});
      try {
        console.info(
          "[shell] previewing candidate version",
          version.versionNumber,
        );
        await recordPipelineStageForVersionRef.current({
          versionId: version._id,
          key: "preview",
          status: "running",
        });

        previewMount = await mountVersionInLayer({
          layer: previewLayer,
          versionId: version._id,
          manifest,
          preview: true,
          initialState,
          publishState: () => {
            /* Preview state cannot replace active state. */
          },
          reportHealthy: () => {
            healthy();
          },
          reportError: (error) => {
            if (cancelled) return;
            unhealthy(new Error(error.message));
            void reportRuntimeErrorRef.current({
              versionId: version._id,
              message: error.message,
              stack: error.stack,
            });
          },
        });

        if (cancelled) {
          await previewMount.unmount();
          previewMount = null;
          return;
        }

        await health;
        if (cancelled) return;
        backendActivationStarted = Boolean(manifest.backend);
        await activateVersionRef.current(version._id);
        if (cancelled) return;
        await recordPipelineStageForVersionRef.current({
          versionId: version._id,
          key: "preview",
          status: "completed",
        });
        console.info(
          "[shell] promoted candidate version",
          version.versionNumber,
        );

        const currentActive = activeMountRef.current;
        activeMountRef.current = null;
        if (currentActive) {
          await Promise.resolve(currentActive.unmount()).catch(() => undefined);
        }

        promotedMount = await mountVersionInLayer({
          layer: activeLayer,
          versionId: version._id,
          manifest,
          initialState,
          publishState: (state) => {
            publishedStateRef.current = {
              versionId: version._id,
              state,
            };
            void publishStateRef.current(state);
          },
          reportHealthy: () => {},
          reportError: (error) => {
            void reportRuntimeErrorRef.current({
              versionId: version._id,
              message: error.message,
              stack: error.stack,
            });
          },
        });

        if (cancelled) {
          await promotedMount.unmount();
          promotedMount = null;
          return;
        }

        if (previewMount) {
          await previewMount.unmount();
          previewMount = null;
        }

        notifyViewportChange();
        console.info(
          "[shell] remounted candidate as active",
          version.versionNumber,
        );
        activeMountRef.current = promotedMount;
        promotedMount = null;
        publishedStateRef.current = {
          versionId: version._id,
          state: initialState,
        };
        mountTransitionRef.current?.(false);
      } catch (error) {
        if (previewMount) {
          await previewMount.unmount();
          previewMount = null;
        }
        if (promotedMount) {
          await promotedMount.unmount();
          promotedMount = null;
        }
        throw error;
      } finally {
        clearTimeout(healthTimer);
        if (!cancelled) previewVersionRef.current = null;
      }
    })().catch((error) => {
      if (cancelled) return;
      mountTransitionRef.current?.(false);
      if (
        !backendActivationStarted &&
        error instanceof ArtifactTemporarilyUnavailable
      ) {
        previewVersionRef.current = null;
        retryTimer = setTimeout(
          () => setPreviewRetry((value) => value + 1),
          5000,
        );
        return;
      }
      // Activation can fail after preview health succeeds. End the stage now,
      // but leave version state to coordinated recovery if activation began.
      if (backendActivationStarted && nextReadyVersion) {
        void recordPipelineStageForVersionRef.current({
          versionId: nextReadyVersion._id,
          key: "preview",
          status: "failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      void reportRuntimeErrorRef.current({
        versionId: backendActivationStarted ? undefined : nextReadyVersion?._id,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    });

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      previewVersionRef.current = null;
      if (previewMount) {
        void previewMount.unmount();
      }
      if (promotedMount) {
        void promotedMount.unmount();
      }
    };
  }, [appId, hostRef, previewEffectVersionId, runnerUpdating, previewRetry]);
}
