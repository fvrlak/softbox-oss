import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { DesktopActionCard } from "./DesktopActionCard";

it("keeps an app visible when its icon fails and retries a changed icon URL", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(DesktopActionCard, {
      title: "Calendar", iconSrc: "/missing.svg",
    })));
    await act(async () => container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("CA");
    expect(container.querySelector('[aria-label="Calendar"]')).not.toBeNull();
    await act(async () => root.render(createElement(DesktopActionCard, {
      title: "Calendar", iconSrc: "/new.svg",
    })));
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/new.svg");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
