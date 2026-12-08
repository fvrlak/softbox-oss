import { expect, test } from "vitest";
import {
  prepareCustomWallpaper,
  customWallpaperMaxBytes,
} from "./customWallpaper";

test("rejects unsupported and oversized files before decoding", async () => {
  await expect(
    prepareCustomWallpaper(
      new File(["<svg/>"], "image.svg", { type: "image/svg+xml" }),
    ),
  ).rejects.toThrow("JPG, PNG, or WebP");
  await expect(
    prepareCustomWallpaper(new File([], "empty.png", { type: "image/png" })),
  ).rejects.toThrow("20 MB");
  const oversized = new File(["image"], "large.png", { type: "image/png" });
  Object.defineProperty(oversized, "size", {
    value: customWallpaperMaxBytes + 1,
  });
  await expect(prepareCustomWallpaper(oversized)).rejects.toThrow("20 MB");
});
