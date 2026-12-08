export const desktopPreferencesStorageKey = "softbox:preferences:v1";
export type DesktopPreferences = {
  showAppNames: boolean;
  reduceMotion: boolean;
};
export const defaultDesktopPreferences: DesktopPreferences = {
  showAppNames: true,
  reduceMotion: false,
};
export function parseDesktopPreferences(
  raw: string | null,
): DesktopPreferences {
  try {
    const value = JSON.parse(raw || "null");
    return {
      showAppNames:
        typeof value?.showAppNames === "boolean" ? value.showAppNames : true,
      reduceMotion:
        typeof value?.reduceMotion === "boolean" ? value.reduceMotion : false,
    };
  } catch {
    return { ...defaultDesktopPreferences };
  }
}
