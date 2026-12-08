import { useEffect, useState } from "react";
import { DesktopIconField } from "./DesktopIconField";
import { ShellDesktopContextMenu } from "./ShellDesktopContextMenu";
import type { useAppCreation } from "./useAppCreation";
import { CreateAppDialog } from "./CreateAppDialog";
import { useCustomWallpaper } from "./useCustomWallpaper";
import { HomeButton } from "./HomeButton";
import { SettingsDialog } from "./SettingsDialog";
import { desktopPreferencesStorageKey, parseDesktopPreferences } from "./desktopPreferences";
import {
  defaultDesktopWallpaperPreference,
  desktopWallpaperStorageKey,
  getDesktopWallpaper,
  parseDesktopWallpaperPreference,
  type DesktopWallpaperPreference,
} from "./desktopWallpaper";
import type { ShellHostEmptyStateContent } from "./shellHostConfig";
import paintIcon from "./paint-icon.png";
type ShellDesktopApp = {
  appId: string;
  slug?: string | null;
  name: string;
  description?: string | null;
  iconAssetPath?: string | null;
  updatedAt?: number;
  activeVersion?: {
    versionNumber: number;
  } | null;
  templateSourceStatus?: string | null;
};

type ShellHostSurfaceProps = {
  content: ShellHostEmptyStateContent;
  apps: ShellDesktopApp[];
  selectedAppId: string | null;
  canCreateApp?: boolean;
  appCreation: ReturnType<typeof useAppCreation>;
  onOpenApps: () => void;
  onSelectApp: (appId: string) => void;
  onUninstallApp?: (appId: string) => Promise<unknown>;
};

function isDesktopContextMenuBlocked(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  if (target.closest("[data-app-context-menu-trigger='true']")) {
    return false;
  }

  return Boolean(
    target.closest(
      [
        "button",
        "input",
        "textarea",
        "select",
        "option",
        "label",
        "a",
        "[role='button']",
        "[role='dialog']",
        "[contenteditable='true']",
      ].join(","),
    ),
  );
}

export function ShellHostSurface({
  apps,
  selectedAppId,
  canCreateApp = false,
  appCreation,
  onOpenApps,
  onSelectApp,
  onUninstallApp,
}: ShellHostSurfaceProps) {
  useEffect(() => {
    for (const creation of appCreation.creations) {
      if (creation.status === "complete" && apps.some(app => app.appId === creation.appId && app.activeVersion))
        appCreation.acknowledge(creation.id);
    }
  }, [apps, appCreation.creations, appCreation.acknowledge]);
  const customWallpaper = useCustomWallpaper();
  const [uninstallError, setUninstallError] = useState<string | null>(null);
  const [uninstallingAppId, setUninstallingAppId] = useState<string | null>(null);
  async function uninstallApp(app: ShellDesktopApp) {
    if (!onUninstallApp || uninstallingAppId) return;
    if (!window.confirm(`Uninstall ${app.name || app.appId}? This removes the app and queues deletion of its published versions and history.`)) return;
    setUninstallError(null);
    setUninstallingAppId(app.appId);
    try {
      await onUninstallApp(app.appId);
    } catch (error) {
      setUninstallError(error instanceof Error ? error.message : "Could not uninstall app. Please try again.");
    } finally {
      setUninstallingAppId(null);
    }
  }
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preferences, setPreferences] = useState(() => {
    try { return parseDesktopPreferences(window.localStorage.getItem(desktopPreferencesStorageKey)); }
    catch { return parseDesktopPreferences(null); }
  });
  useEffect(() => {
    document.documentElement.dataset.softboxReducedMotion = String(preferences.reduceMotion);
    try { window.localStorage.setItem(desktopPreferencesStorageKey, JSON.stringify(preferences)); } catch { /* Keep preferences for this session. */ }
  }, [preferences]);
  const [wallpaperPreference, setWallpaperPreference] =
    useState<DesktopWallpaperPreference>(() => {
      if (typeof window === "undefined") {
        return defaultDesktopWallpaperPreference;
      }

      try {
        return (
          parseDesktopWallpaperPreference(
            window.localStorage.getItem(desktopWallpaperStorageKey),
          ) ?? defaultDesktopWallpaperPreference
        );
      } catch {
        return defaultDesktopWallpaperPreference;
      }
    });

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    try {
      window.localStorage.setItem(
        desktopWallpaperStorageKey,
        JSON.stringify(wallpaperPreference),
      );
    } catch {
      // Ignore storage failures. Wallpaper changes still work for the current session.
    }
  }, [wallpaperPreference]);

  const activeWallpaper = getDesktopWallpaper(wallpaperPreference.wallpaperId, customWallpaper.wallpaper);
  return (
    <>
      <ShellDesktopContextMenu
        canCreateApp={canCreateApp}
        onOpenSettings={() => setSettingsOpen(true)}
        onCreateApp={() => setCreateModalOpen(true)}
        onOpenApps={onOpenApps}
      >
        <section
          className="pointer-events-none absolute inset-0 z-10 flex items-stretch justify-stretch overflow-hidden"
          onContextMenuCapture={(event) => {
            if (isDesktopContextMenuBlocked(event.target))
              event.stopPropagation();
          }}
        >
          <div
            className="shell-desktop-wallpaper pointer-events-auto relative h-full w-full overflow-hidden border-0 px-6 py-6 shadow-none sm:px-8 sm:py-8"
            data-app-names={preferences.showAppNames ? "visible" : "hidden"}
            style={{
              backgroundColor: activeWallpaper.backgroundColor ?? "#000000",
              backgroundImage: `url("${activeWallpaper.src}")`,
              backgroundPosition: "center center",
              backgroundRepeat: "no-repeat",
              backgroundSize: wallpaperPreference.fit,
            }}
          >
            {canCreateApp && <button type="button" onClick={() => setCreateModalOpen(true)} className="absolute bottom-6 right-6 z-20 rounded-lg bg-white px-5 py-3 font-semibold text-slate-900 shadow-lg hover:bg-slate-100">+ Create app</button>}
            <DesktopIconField
              apps={[
                ...apps.map((app) => {
                  const creation = appCreation.creations.find(item => item.appId === app.appId);
                  const pending = creation && (creation.status !== "complete" || !app.activeVersion);
                  return {
                    appId: app.appId,
                    previousId: creation?.id,
                    title: app.name || app.appId,
                    iconSrc: app.iconAssetPath
                      ? `${app.iconAssetPath}?v=${app.updatedAt ?? 0}`
                      : creation?.iconSrc ?? (app.slug === "dashboard" ? paintIcon : undefined),
                    selected: selectedAppId === app.appId,
                    actions: !pending && onUninstallApp && !uninstallingAppId ? [{
                      label: "Uninstall",
                      tone: "secondary" as const,
                      onClick: () => { void uninstallApp(app); },
                    }] : [],
                    creating: Boolean(pending && creation.status !== "failed"),
                    error: pending ? creation.error : undefined,
                    onOpen: pending ? undefined : () => onSelectApp(app.appId),
                    onRetry: pending && creation.status === "failed" ? () => appCreation.retry(creation) : undefined,
                  };
                }),
                ...appCreation.creations.filter(item => !apps.some(app => app.appId === item.appId)).map(creation => ({
                  appId: creation.id,
                  title: creation.input.name,
                  iconSrc: creation.iconSrc,
                  creating: creation.status !== "failed",
                  error: creation.error,
                  onRetry: creation.status === "failed" ? () => appCreation.retry(creation) : undefined,
                })),
              ]}
            />
          </div>
        </section>
      </ShellDesktopContextMenu>
      {uninstallError && (
        <div role="alert" className="fixed bottom-6 left-6 z-50 rounded-xl bg-red-950 p-4 text-sm text-white">
          {uninstallError}
          <button type="button" className="ml-4 underline" onClick={() => setUninstallError(null)}>Dismiss</button>
        </div>
      )}
      {import.meta.env.VITE_WORKOS_AUTH === "1" && (
        <HomeButton onOpenSettings={() => setSettingsOpen(true)} />
      )}
      {createModalOpen && canCreateApp && (
        <CreateAppDialog
          onClose={() => setCreateModalOpen(false)}
          onCreate={appCreation.start}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          customWallpaper={customWallpaper}
          wallpaperPreference={wallpaperPreference}
          setWallpaperPreference={setWallpaperPreference}
          preferences={preferences}
          setPreferences={setPreferences}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </>
  );
}
