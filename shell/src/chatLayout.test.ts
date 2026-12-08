import { afterEach, expect, it } from "vitest";
import {
  CHAT_LAYOUT_KEY,
  defaultChatLayout,
  noChatInsets,
  readChatLayout,
  resolveChatLayout,
} from "./chatLayout";
afterEach(() => localStorage.clear());
it("keeps floating chat as the default and tolerates invalid saved settings", () => {
  expect(readChatLayout()).toEqual(defaultChatLayout);
  localStorage.setItem(CHAT_LAYOUT_KEY, "not json");
  expect(readChatLayout()).toEqual(defaultChatLayout);
  localStorage.setItem(
    CHAT_LAYOUT_KEY,
    JSON.stringify({ position: "right", mode: "docked", right: 99999 }),
  );
  expect(readChatLayout().right).toBe(1200);
});
it.each(["left", "right", "bottom"] as const)(
  "reserves space only for an open docked %s panel",
  (position) => {
    const pref = { ...defaultChatLayout, position };
    expect(resolveChatLayout(pref, 1200, 900, true).insets[position]).toBe(
      pref[position],
    );
    expect(resolveChatLayout(pref, 1200, 900, false).insets).toEqual(
      noChatInsets,
    );
    expect(
      resolveChatLayout({ ...pref, mode: "overlay" }, 1200, 900, true).insets,
    ).toEqual(noChatInsets);
  },
);
it("temporarily overlays on mobile without changing the stored docked preference", () => {
  const pref = { ...defaultChatLayout, position: "right" as const };
  expect(resolveChatLayout(pref, 390, 844, true)).toMatchObject({
    mode: "overlay",
    size: 374,
    insets: noChatInsets,
  });
  expect(resolveChatLayout(pref, 1200, 900, true)).toMatchObject({
    mode: "docked",
    size: 420,
    insets: { ...noChatInsets, right: 420 },
  });
});
it("bounds panel sizes to leave usable app space", () => {
  expect(
    resolveChatLayout(
      { ...defaultChatLayout, position: "right", right: 1200 },
      800,
      600,
      true,
    ).size,
  ).toBe(480);
  expect(
    resolveChatLayout(
      { ...defaultChatLayout, position: "bottom", bottom: 1200 },
      800,
      400,
      true,
    ).size,
  ).toBe(220);
});
