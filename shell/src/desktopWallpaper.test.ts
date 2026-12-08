import { describe, expect, it } from "vitest";
import {
  defaultDesktopWallpaperPreference,
  getDesktopWallpaper,
  parseDesktopWallpaperPreference,
  resolveDesktopWallpaperPreference,
} from "./desktopWallpaper";

describe("parseDesktopWallpaperPreference", () => {
  it("returns null for malformed input", () => {
    expect(parseDesktopWallpaperPreference("{")).toBeNull();
  });

  it("parses valid wallpaper preferences", () => {
    expect(
      parseDesktopWallpaperPreference(
        JSON.stringify({
          wallpaperId: "classic",
          fit: "contain",
        }),
      ),
    ).toEqual({
      wallpaperId: "classic",
      fit: "contain",
    });
  });
});

describe("resolveDesktopWallpaperPreference", () => {
  it("falls back to the default preference when the payload is invalid", () => {
    expect(
      resolveDesktopWallpaperPreference({
        wallpaperId: "missing",
        fit: "stretch" as "cover",
      }),
    ).toEqual(defaultDesktopWallpaperPreference);
  });
});

describe("getDesktopWallpaper", () => {
  it("falls back to the default wallpaper when the id is missing", () => {
    expect(getDesktopWallpaper("missing").id).toBe(
      defaultDesktopWallpaperPreference.wallpaperId,
    );
  });
});

it("preserves custom selection and fit across reloads and falls back when the image is missing", () => {
  expect(
    parseDesktopWallpaperPreference(
      JSON.stringify({ wallpaperId: "custom", fit: "contain" }),
    ),
  ).toEqual({ wallpaperId: "custom", fit: "contain" });
  const custom = {
    id: "custom",
    label: "Your image",
    description: "Saved on this device.",
    src: "blob:saved",
  };
  expect(getDesktopWallpaper("custom", custom)).toBe(custom);
  expect(getDesktopWallpaper("custom", null).id).toBe(
    defaultDesktopWallpaperPreference.wallpaperId,
  );
  expect(getDesktopWallpaper("classic", custom).id).toBe("classic");
});
