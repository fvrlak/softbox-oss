import { expect, it } from "vitest";
import { parseDesktopPreferences } from "./desktopPreferences";
it("restores valid preferences and recovers from missing or malformed storage", () => {
  expect(parseDesktopPreferences('{"showAppNames":false,"reduceMotion":true}')).toEqual({ showAppNames: false, reduceMotion: true });
  for (const value of [null, "broken", "[]", '{"showAppNames":"false","reduceMotion":1}'])
    expect(parseDesktopPreferences(value)).toEqual({ showAppNames: true, reduceMotion: false });
});
