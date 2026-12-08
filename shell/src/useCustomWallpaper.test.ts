import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { useCustomWallpaper } from "./useCustomWallpaper";
const storage = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  prepare: vi.fn(),
}));
vi.mock("./customWallpaper", () => ({
  customWallpaperId: "custom",
  loadCustomWallpaper: storage.load,
  saveCustomWallpaper: storage.save,
  deleteCustomWallpaper: storage.remove,
  prepareCustomWallpaper: storage.prepare,
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test("loads saved images, retains the previous wallpaper on failure, and releases replaced URLs", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const first = new Blob(["first"], { type: "image/webp" });
  const second = new Blob(["second"], { type: "image/webp" });
  storage.load.mockResolvedValue(first);
  storage.prepare.mockResolvedValue(second);
  const createURL = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second");
  const revokeURL = vi
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(() => {});
  const container = document.createElement("div");
  const root = createRoot(container);
  let wallpaper!: ReturnType<typeof useCustomWallpaper>;
  function Harness() {
    wallpaper = useCustomWallpaper();
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    expect(wallpaper.wallpaper?.src).toBe("blob:first");
    storage.save.mockRejectedValueOnce(new Error("Storage full"));
    await act(async () => {
      expect(
        await wallpaper.upload(
          new File(["image"], "image.png", { type: "image/png" }),
        ),
      ).toBe(false);
    });
    expect(wallpaper.wallpaper?.src).toBe("blob:first");
    expect(wallpaper.error).toBe("Storage full");
    expect(revokeURL).not.toHaveBeenCalled();
    await act(async () => {
      expect(
        await wallpaper.upload(
          new File(["image"], "image.png", { type: "image/png" }),
        ),
      ).toBe(true);
    });
    expect(storage.save).toHaveBeenLastCalledWith(second);
    expect(wallpaper.wallpaper?.src).toBe("blob:second");
    expect(wallpaper.error).toBeNull();
    expect(revokeURL).toHaveBeenCalledWith("blob:first");
    storage.remove.mockRejectedValueOnce(new Error("Storage unavailable"));
    await act(async () => {
      expect(await wallpaper.remove()).toBe(false);
    });
    expect(wallpaper.wallpaper?.src).toBe("blob:second");
    await act(async () => {
      expect(await wallpaper.remove()).toBe(true);
    });
    expect(wallpaper.wallpaper).toBeNull();
    expect(revokeURL).toHaveBeenCalledWith("blob:second");
    expect(createURL).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});
