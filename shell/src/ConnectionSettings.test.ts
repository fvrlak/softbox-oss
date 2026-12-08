import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ConnectionSettings } from "./ConnectionSettings";
const data = vi.hoisted(() => ({ execution: undefined as any }));
vi.mock("convex/react", () => ({
  useQuery: (name: string) =>
    name === "connections:status"
      ? { workspace: {} }
      : { execution: data.execution },
}));
vi.mock("./HarnessConnection", () => ({
  HarnessConnection: ({ consumer }: { consumer: string }) =>
    createElement("p", null, `Connection form: ${consumer}`),
}));
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.stubEnv("VITE_WORKOS_AUTH", "1");
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  data.execution = undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
});
async function render(section: "harnesses" | "features" = "harnesses") {
  await act(async () =>
    root.render(createElement(ConnectionSettings, { section })),
  );
}
it("loads the saved harness when account state arrives and restores it after Settings is reopened", async () => {
  await render();
  expect(container.querySelector("select")!.value).toBe("codex");
  data.execution = {
    harness: "opencode",
    model: "opencode/kimi-test",
    connectionRevision: 2,
  };
  await render();
  expect(container.querySelector("select")!.value).toBe("opencode");
  expect(container.textContent).not.toContain("opencode/kimi-test");
  await act(async () => {
    const select = container.querySelector("select")!;
    select.value = "claude-code";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(container.textContent).toContain("Connection form: claude-code");
  expect(container.textContent).not.toContain("Saved selection: OpenCode");
  await act(async () => root.render(null));
  await render();
  expect(container.querySelector("select")!.value).toBe("opencode");
});
it("keeps the feature picker separate from the saved coding harness", async () => {
  data.execution = {
    harness: "opencode",
    model: "opencode/kimi-test",
    connectionRevision: 2,
  };
  await render("features");
  expect(container.querySelector("select")!.value).toBe("images");
  expect(container.textContent).not.toContain("Saved selection:");
});
it.each(["codex", "opencode"])("does not present a saved Settings model for native %s", async harness => {
  data.execution = {
    harness,
    model: "outdated-settings-model",
    connectionRevision: 2,
  };
  await render();
  expect(container.querySelector("select")!.value).toBe(harness);
  expect(container.textContent).toContain(`Connection form: ${harness}`);
  expect(container.textContent).not.toContain("Saved selection:");
  expect(container.textContent).not.toContain("outdated-settings-model");
});
