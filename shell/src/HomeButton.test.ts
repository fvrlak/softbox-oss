import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HomeButton } from "./HomeButton";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("renders a centered icon-only button that opens Settings", async () => {
  const onOpenSettings = vi.fn();
  await act(async () => {
    root.render(createElement(HomeButton, { onOpenSettings }));
  });
  const button = container.querySelector("button[aria-label='Open Settings']")!;
  const mark = button.querySelector("svg")!;
  expect(mark.getAttribute("aria-hidden")).toBe("true");
  expect(mark.getAttribute("width")).toBe("64");
  expect(button.className).toContain("left-1/2");
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
});
