import { useEffect, useRef, useState } from "react";
import {
  customWallpaperId,
  deleteCustomWallpaper,
  loadCustomWallpaper,
  prepareCustomWallpaper,
  saveCustomWallpaper,
} from "./customWallpaper";
import type { DesktopWallpaperOption } from "./desktopWallpaper";

export function useCustomWallpaper() {
  const [blob, setBlob] = useState<Blob | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);
  useEffect(() => {
    let cancelled = false;
    void loadCustomWallpaper()
      .then(
        (saved) => {
          if (!cancelled) setBlob(saved);
        },
        () => {
          if (!cancelled)
            setError(
              "Your saved wallpaper couldn't be loaded. Allow browser storage and try uploading it again.",
            );
        },
      )
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!blob) {
      setSrc(null);
      return;
    }
    const url = URL.createObjectURL(blob);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  async function change(file?: File): Promise<boolean> {
    if (loading || working.current) return false;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      if (file) {
        const next = await prepareCustomWallpaper(file);
        await saveCustomWallpaper(next);
        setBlob(next);
      } else {
        await deleteCustomWallpaper();
        setBlob(null);
      }
      return true;
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Couldn't save your wallpaper. Please try again.",
      );
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const wallpaper: DesktopWallpaperOption | null = src
    ? {
        id: customWallpaperId,
        label: "Your image",
        description: "Saved on this device.",
        src,
        backgroundColor: "#000000",
      }
    : null;
  return {
    wallpaper,
    loading,
    busy,
    error,
    upload: (file: File) => change(file),
    remove: () => change(),
  };
}
