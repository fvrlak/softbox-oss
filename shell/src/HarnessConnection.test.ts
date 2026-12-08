import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { HarnessConnection, type Consumer } from "./HarnessConnection";
const data = vi.hoisted(() => ({
  machine: null as any,
  mutation: vi.fn(),
  query: vi.fn(),
  fingerprint: "fingerprint",
  payload: null as any,
  seal: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useConvex: () => data,
  useQuery: () => data.machine,
}));
vi.mock("jose", () => ({
  generateKeyPair: async () => ({ publicKey: {}, privateKey: {} }),
  exportJWK: async () => ({ kty: "RSA", n: "public", e: "AQAB" }),
  compactDecrypt: async () => ({
    plaintext: new TextEncoder().encode(
      JSON.stringify(
        data.payload ?? {
          grantId: "grant",
          status: {
            authenticated: true,
            revision: 2,
            models: ["claude-test"],
          },
        },
      ),
    ),
  }),
}));
vi.mock("../../worker/src/shared/credentialEnvelope", () => ({
  keyFingerprint: async () => data.fingerprint,
  sealCredential: (...args: any[]) => data.seal(...args),
}));
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  data.fingerprint = "fingerprint";
  data.payload = null;
  data.seal.mockReset().mockResolvedValue("encrypted");
  data.machine = {
    machineId: "machine",
    automaticallyVerified: true,
    fingerprint: "fingerprint",
    publicKey: "{}",
    heartbeatAt: Date.now(),
    connections: [],
    execution: { harness: "codex", model: "previous" },
  };
  data.mutation
    .mockReset()
    .mockImplementation(async (name: string) =>
      name === "credentialSetup:begin"
        ? { grantId: "grant", expiresAt: Date.now() + 60000 }
        : {},
    );
  data.query
    .mockReset()
    .mockResolvedValue({ state: "finished", response: "encrypted" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});
async function render(
  consumer: Consumer = "claude-code",
  onOpenUpdates?: () => void,
) {
  await act(async () =>
    root.render(createElement(HarnessConnection, { consumer, onOpenUpdates })),
  );
}
async function loadModels() {
  await render();
  const check = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Check connection",
  )!;
  await act(async () => check.click());
}
async function select() {
  await act(async () => {
    const element = container.querySelector("select")!;
    element.value = "claude-test";
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(saves()).toHaveLength(0);
  const save = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Save selection",
  )!;
  await act(async () => save.click());
}
function publish(revision = 2) {
  data.machine = {
    ...data.machine,
    connections: [
      {
        harness: "claude-code",
        model: "claude-test",
        connectionRevision: revision,
        ready: true,
      },
    ],
  };
}
function saves() {
  return data.mutation.mock.calls.filter(
    ([name]) => name === "machines:selectExecution",
  );
}
it("keeps an immediate selection and saves it once the matching runner report arrives", async () => {
  await loadModels();
  await select();
  expect(container.querySelector("select")!.value).toBe("claude-test");
  expect(container.textContent).toContain("saved automatically");
  expect(saves()).toHaveLength(0);
  // An intermediate heartbeat can still describe the old connection.
  publish(1);
  await render();
  expect(container.querySelector("select")!.value).toBe("claude-test");
  expect(saves()).toHaveLength(0);
  publish();
  await render();
  expect(saves()).toEqual([
    [
      "machines:selectExecution",
      {
        machineId: "machine",
        execution: {
          harness: "claude-code",
          model: "claude-test",
          connectionRevision: 2,
        },
      },
    ],
  ]);
  expect(container.querySelector("select")!.value).toBe("claude-test");
  expect(container.querySelector("select")!.disabled).toBe(false);
  expect(container.textContent).toContain("Selection saved.");
  publish();
  await render();
  expect(saves()).toHaveLength(1);
});
it("does not save a pending choice against a replaced connection", async () => {
  await loadModels();
  await select();
  publish(3);
  await render();
  expect(saves()).toHaveLength(0);
  expect(container.textContent).toContain("connection changed");
  expect(container.querySelector("select")!.disabled).toBe(false);
});
it("unlocks the form if a runner never reports the connection", async () => {
  vi.useFakeTimers();
  await loadModels();
  await select();
  await act(async () => vi.advanceTimersByTime(60000));
  expect(saves()).toHaveLength(0);
  expect(container.textContent).toContain("has not reported");
  expect(container.querySelector("select")!.disabled).toBe(false);
});
it("reports a failed save without pretending every error is a pending heartbeat", async () => {
  publish();
  await loadModels();
  data.mutation.mockRejectedValueOnce(new Error("Network unavailable"));
  await select();
  expect(container.textContent).toContain("Could not save this model");
  expect(container.querySelector("select")!.disabled).toBe(false);
});
it.each(["codex", "opencode"] as const)("activates connected %s without model controls or another fingerprint entry", async consumer => {
  data.machine.automaticallyVerified = false;
  data.machine.execution = null;
  data.machine.connections = [
    {
      harness: consumer,
      model: "catalog-default",
      connectionRevision: 2,
      ready: true,
    },
  ];
  await render(consumer);
  expect(saves()).toEqual([
    [
      "machines:selectExecution",
      {
        machineId: "machine",
        execution: {
          harness: consumer,
          model: "catalog-default",
          connectionRevision: 2,
        },
      },
    ],
  ]);
  expect(container.textContent).toContain(`${consumer === "codex" ? "Codex" : "OpenCode"} connected`);
  expect(container.textContent).toContain("Reconnect");
  expect(container.querySelector("select")).toBeNull();
  expect(container.textContent).not.toContain("Save selection");
  expect(container.textContent).not.toContain("catalog-default");
  expect(container.querySelector("input")).toBeNull();
  expect(
    container.querySelector("details.connection-details")!.hasAttribute("open"),
  ).toBe(false);
  data.machine = {
    ...data.machine,
    connections: [...data.machine.connections],
  };
  await render(consumer);
  expect(saves()).toHaveLength(1);
});
it("connects through the existing pairing and activates after the new credential report arrives", async () => {
  data.machine.automaticallyVerified = false;
  data.machine.execution = null;
  data.payload = {
    grantId: "grant",
    status: { authenticated: true, revision: 2, models: ["catalog-default"] },
  };
  await render("codex");
  expect(container.textContent).not.toContain("Sign in with ChatGPT");
  const apiDetails = container.querySelector("form")!;
  await act(async () => {
    const input = apiDetails.querySelector("input")!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "test-api-key");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    apiDetails.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(data.mutation).toHaveBeenCalledWith(
    "credentialSetup:begin",
    expect.objectContaining({ fingerprint: "fingerprint" }),
  );
  expect(data.seal).toHaveBeenCalledWith(
    {},
    expect.objectContaining({
      consumer: "codex",
      action: "api-key",
      apiKey: "test-api-key",
    }),
  );
  expect(saves()).toHaveLength(0);
  data.machine = {
    ...data.machine,
    connections: [
      {
        harness: "codex",
        model: "catalog-default",
        connectionRevision: 2,
        ready: true,
      },
    ],
  };
  await render("codex");
  expect(saves()).toHaveLength(1);
  expect(container.textContent).toContain("Codex connected");
  expect(container.querySelector("select")).toBeNull();
});
it("rejects a different encryption key before sending any credentials", async () => {
  data.fingerprint = "wrong-machine";
  await render("codex");
  await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(container.textContent).toContain("machine identity does not match");
  expect(data.mutation).not.toHaveBeenCalled();
  expect(data.seal).not.toHaveBeenCalled();
});
it("disconnects Codex without reactivating its stale heartbeat", async () => {
  data.machine.execution = {
    harness: "codex",
    model: "catalog-default",
    connectionRevision: 2,
  };
  data.machine.connections = [{ ...data.machine.execution, ready: true }];
  data.payload = {
    grantId: "grant",
    status: { authenticated: false, revision: 3, models: [] },
  };
  await render("codex");
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Disconnect",
  )!;
  await act(async () => button.click());
  expect(saves()).toHaveLength(0);
  expect(container.textContent).toContain("OpenAI API key");
  expect(container.textContent).not.toContain("Sign in with ChatGPT");
  expect(container.textContent).not.toContain("Codex connected");
});
it("opens machine updates directly from the Codex connection", async () => {
  const open = vi.fn();
  await render("codex", open);
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Check for updates",
  )!;
  await act(async () => button.click());
  expect(open).toHaveBeenCalledTimes(1);
});

it("offers account login only when the server grants the staging operator capability", async () => {
  await render("codex");
  expect(container.textContent).not.toContain("Sign in with ChatGPT");
  data.machine.allowAccountLogin = true;
  await render("codex");
  const login = [...container.querySelectorAll("button")].find(b => b.textContent === "Sign in with ChatGPT")!;
  await act(async () => login.click());
  expect(data.mutation).toHaveBeenCalledWith("credentialSetup:begin", expect.objectContaining({ action: "device-login" }));
});

it.each(["codex", "claude-code", "opencode"] as const)("finishes %s onboarding only after the machine reports the new key and activation is saved", async consumer => {
  const model = `${consumer}-model`;
  const connected = vi.fn().mockResolvedValue(undefined);
  const busy = vi.fn();
  data.machine.execution = null;
  data.payload = { grantId: "grant", status: { authenticated: true, revision: 2, models: [model] } };
  const update = () => act(async () => root.render(createElement(HarnessConnection, { consumer, onboarding: true, formId: "onboarding-key", onConnected: connected, onBusyChange: busy })));
  await update();
  const form = container.querySelector("form")!;
  expect(form.id).toBe("onboarding-key");
  expect(container.textContent).not.toContain("Sign in with ChatGPT");
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(connected).not.toHaveBeenCalled();
  expect(saves()).toHaveLength(0);
  expect(busy).toHaveBeenLastCalledWith(true);
  data.machine = { ...data.machine, connections: [{ harness: consumer, model, connectionRevision: 2, ready: true }] };
  await update();
  expect(saves()).toHaveLength(1);
  expect(connected).toHaveBeenCalledTimes(1);
});
