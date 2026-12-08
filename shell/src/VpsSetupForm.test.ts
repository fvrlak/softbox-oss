import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { VpsSetupForm } from "./VpsSetupForm";
const data = vi.hoisted(() => ({ request: vi.fn(), mutation: vi.fn() }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: data.mutation }),
}));
vi.mock("./hostedRequest", () => ({ request: data.request }));
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  data.request.mockReset().mockResolvedValue({ accepted: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render(setup: any = null) {
  await act(async () => root.render(createElement(VpsSetupForm, { setup })));
}
it.each(["key", "password"])(
  "submits %s credentials once through the authenticated HTTP route and clears them",
  async (auth) => {
    await render();
    await act(async () => {
      const select = container.querySelector("select")!;
      select.value = auth;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    (container.querySelector('[name="host"]') as HTMLInputElement).value =
      "34.78.194.7";
    (container.querySelector('[name="secret"]') as HTMLInputElement).value =
      "private-secret";
    await act(async () =>
      container
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(data.request).toHaveBeenCalledWith(
      "/api/connections/vps",
      "POST",
      expect.objectContaining({
        host: "34.78.194.7",
        username: "root",
        port: 22,
        auth,
        secret: "private-secret",
      }),
    );
    expect(
      (container.querySelector('[name="secret"]') as HTMLInputElement).value,
    ).toBe("");
    expect(container.textContent).toContain("Connecting to your server");
  },
);
it("preserves server details on retry, shows errors, and never repopulates credentials", async () => {
  await render({
    state: "error",
    host: "34.78.194.7",
    username: "ubuntu",
    port: 2222,
  });
  data.request.mockRejectedValue(new Error("Server unavailable"));
  (container.querySelector('[name="secret"]') as HTMLInputElement).value =
    "private-secret";
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(data.request).toHaveBeenCalledWith(
    expect.anything(),
    "POST",
    expect.objectContaining({
      host: "34.78.194.7",
      username: "ubuntu",
      port: 2222,
    }),
  );
  expect(container.textContent).toContain("Server unavailable");
  expect(
    (container.querySelector('[name="secret"]') as HTMLInputElement).value,
  ).toBe("");
});
