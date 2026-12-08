import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { CreateAppDialog } from "./CreateAppDialog";

test("hands the icon brief to desktop creation and closes immediately", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const create = vi.fn();
  const close = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(CreateAppDialog, { onClose: close, onCreate: create }),
      ),
    );
    const name = container.querySelector<HTMLInputElement>("#create-app-name")!;
    const icon =
      container.querySelector<HTMLTextAreaElement>("#create-app-icon")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(name, " Budget ");
      name.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(icon, "A gold coin");
      icon.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((b) => b.textContent?.trim() === "Create app")!
        .click(),
    );
    expect(create).toHaveBeenCalledWith({
      name: "Budget",
      slug: undefined,
      iconDescription: "A gold coin",
    });
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
