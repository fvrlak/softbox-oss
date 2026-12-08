import { useCallback, useRef, useState } from "react";

export type CreateAppInput = {
  name: string;
  slug?: string;
  iconDescription?: string;
};
export type AppCreation = {
  id: string;
  input: CreateAppInput;
  operationId?: string;
  appId?: string;
  iconSrc?: string;
  status: "creating" | "complete" | "failed";
  error?: string;
};

type CreationResponse = {
  ok?: boolean;
  pending?: boolean;
  operationId?: string;
  appId?: string;
  iconSrc?: string;
  error?: string;
};

/** Lives in the shell, so opening an app doesn't interrupt desktop creation. */
export function useAppCreation() {
  const [creations, setCreations] = useState<AppCreation[]>([]);
  const running = useRef(new Set<string>());
  const update = (id: string, patch: Partial<AppCreation>) =>
    setCreations((items) =>
      items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );

  async function run(creation: AppCreation) {
    if (running.current.has(creation.id)) return;
    running.current.add(creation.id);
    update(creation.id, { status: "creating", error: undefined });
    let operationId = creation.operationId;
    let iconSrc = creation.iconSrc;
    try {
      let input = creation.input;
      if (!operationId && input.iconDescription) {
        // Installed runners may still require Images for any icon brief. Check
        // the machine directly so missing credentials don't block app creation.
        const health = await fetch("/healthz")
          .then((response) => (response.ok ? response.json() : null))
          .catch(() => null);
        if (
          Array.isArray(health?.features) &&
          !health.features.includes("images")
        ) {
          const { iconDescription, ...withoutIcon } = input;
          input = withoutIcon;
        }
      }
      while (true) {
        const response = await fetch("/__softbox/create-app", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            operationId ? { operationId, includeIcon: !iconSrc } : input,
          ),
        });
        const payload = (await response
          .json()
          .catch(() => null)) as CreationResponse | null;
        if (!response.ok || !payload?.ok) {
          // A terminal server failure can restart creation. A network failure keeps
          // the operation ID, so Retry resumes polling without another paid call.
          if (
            payload?.ok === false ||
            (response.status >= 400 && response.status < 500)
          )
            update(creation.id, { operationId: undefined });
          throw new Error(
            payload?.error ??
              `Creation request failed (${response.status}). Try again.`,
          );
        }
        operationId = payload.operationId ?? operationId;
        iconSrc = payload.iconSrc ?? iconSrc;
        update(creation.id, {
          operationId,
          iconSrc,
          ...(payload.appId ? { appId: payload.appId } : {}),
        });
        if (!payload.pending) {
          if (!payload.appId)
            throw new Error(
              "Creation finished without an app ID. Retry to check its status.",
            );
          update(creation.id, { status: "complete" });
          break;
        }
        if (!operationId)
          throw new Error(
            "Creation status is unavailable. Retry to check the app.",
          );
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    } catch (error) {
      update(creation.id, {
        status: "failed",
        error: error instanceof Error ? error.message : "App creation failed.",
      });
    } finally {
      running.current.delete(creation.id);
    }
  }

  function start(input: CreateAppInput) {
    const creation: AppCreation = {
      id: `creating:${crypto.randomUUID()}`,
      input,
      status: "creating",
    };
    setCreations((items) => [...items, creation]);
    void run(creation);
  }
  const acknowledge = useCallback(
    (id: string) =>
      setCreations((items) => items.filter((item) => item.id !== id)),
    [],
  );
  return {
    creations,
    start,
    acknowledge,
    retry: (creation: AppCreation) => {
      void run(creation);
    },
  };
}
