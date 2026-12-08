import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { DesktopIconField } from "./DesktopIconField";
import { desktopIconLayoutStorageKey } from "./desktopIconLayout";

const drag = vi.hoisted(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
  return { end: undefined as any };
});
vi.mock("@dnd-kit/react", () => ({
  DragDropProvider: (props: any) => { drag.end = props.onDragEnd; return props.children; },
  PointerSensor: { configure: () => ({}) },
  KeyboardSensor: {},
  useDraggable: () => ({ ref: () => {}, isDragging: false }),
  useDroppable: () => ({ ref: () => {}, isDropTarget: false }),
}));

test("dropping swaps slots without replacing either icon and cancellation preserves layout", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(DesktopIconField, { apps: [
      { appId: "one", title: "One" }, { appId: "two", title: "Two" },
    ] })));
    const one = container.querySelector('[aria-label="One"]');
    const two = container.querySelector('[aria-label="Two"]');
    await act(async () => drag.end({ canceled: false, operation: { source: { id: "one" }, target: { id: "desktop-slot:1" } } }));
    expect(container.querySelector('[aria-label="One"]')).toBe(one);
    expect(container.querySelector('[aria-label="Two"]')).toBe(two);
    expect(JSON.parse(localStorage.getItem(desktopIconLayoutStorageKey)!)).toEqual({ one: 1, two: 0 });
    await act(async () => drag.end({ canceled: true, operation: { source: { id: "one" }, target: { id: "desktop-slot:2" } } }));
    expect(JSON.parse(localStorage.getItem(desktopIconLayoutStorageKey)!)).toEqual({ one: 1, two: 0 });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
  }
});
