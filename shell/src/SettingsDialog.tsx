import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  Monitor,
  Settings2,
  Cpu,
  Check,
  Power,
  Cable,
  Palette,
  Download,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@shell/components/ui/dialog";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@shell/components/ui/tabs";
import { Button } from "@shell/components/ui/button";
import { Switch } from "@shell/components/ui/switch";
import { SystemSettings } from "./SystemSettings";
import { ConnectionSettings } from "./ConnectionSettings";
import { MachineSettings } from "./MachineSettings";
import { UpdateSettings, useRunnerUpdateStatus } from "./UpdateSettings";
import {
  defaultDesktopWallpaperPreference,
  desktopWallpaperOptions,
  getDesktopWallpaper,
  type DesktopWallpaperPreference,
} from "./desktopWallpaper";
import { customWallpaperId } from "./customWallpaper";
import type { useCustomWallpaper } from "./useCustomWallpaper";
import type { DesktopPreferences } from "./desktopPreferences";
import "./SettingsDialog.css";

const categories = [
  {
    id: "display",
    label: "Display",
    icon: Monitor,
    description: "Personalize your desktop and wallpaper.",
  },
  {
    id: "general",
    label: "General",
    icon: Settings2,
    description: "Make Softbox work the way you like.",
  },
  {
    id: "system",
    label: "System",
    icon: Cpu,
    description: "See how your workspace is running.",
  },
  {
    id: "harness",
    label: "Harnesses",
    icon: Cable,
    description: "Connect the coding tool you want to use.",
  },
  {
    id: "features",
    label: "Feature connections",
    icon: Cable,
    description: "Machine-local keys for images, voice, and integrations.",
  },
  {
    id: "personalization",
    label: "Personalization",
    icon: Palette,
    description: "Make Softbox look like yours.",
  },
  {
    id: "updates",
    label: "Updates",
    icon: Download,
    description: "Keep your coding tools and machine software up to date.",
  },
  {
    id: "machines",
    label: "Machines",
    icon: Power,
    description: "Manage the machine running your workspace.",
  },
] as const;
const categoryStorageKey = "softbox.settings.category";
function savedCategory() {
  try {
    const saved = localStorage.getItem(categoryStorageKey);
    return (
      categories.find((category) => category.id === saved)?.id ?? "display"
    );
  } catch {
    return "display";
  }
}

export function SettingsDialog({
  customWallpaper,
  wallpaperPreference,
  setWallpaperPreference,
  preferences,
  setPreferences,
  onClose,
}: {
  customWallpaper: ReturnType<typeof useCustomWallpaper>;
  wallpaperPreference: DesktopWallpaperPreference;
  setWallpaperPreference: Dispatch<SetStateAction<DesktopWallpaperPreference>>;
  preferences: DesktopPreferences;
  setPreferences: Dispatch<SetStateAction<DesktopPreferences>>;
  onClose: () => void;
}) {
  const updates = useRunnerUpdateStatus();
  const [tab, setTab] = useState<string>(savedCategory);
  const contentRef = useRef<HTMLDivElement>(null);
  const category = categories.find((item) => item.id === tab) ?? categories[0];
  function selectCategory(value: string) {
    setTab(value);
    contentRef.current?.scrollTo({ top: 0 });
    try {
      localStorage.setItem(categoryStorageKey, value);
    } catch {
      /* Storage can be unavailable. */
    }
  }
  const uploadInput = useRef<HTMLInputElement>(null);
  const activeWallpaper = getDesktopWallpaper(
    wallpaperPreference.wallpaperId,
    customWallpaper.wallpaper,
  );
  const wallpapers = customWallpaper.wallpaper
    ? [...desktopWallpaperOptions, customWallpaper.wallpaper]
    : desktopWallpaperOptions;
  async function upload(file: File) {
    if (await customWallpaper.upload(file))
      setWallpaperPreference((current) => ({
        ...current,
        wallpaperId: customWallpaperId,
      }));
  }
  async function removeUpload() {
    if (await customWallpaper.remove())
      setWallpaperPreference((current) =>
        current.wallpaperId === customWallpaperId
          ? {
              ...current,
              wallpaperId: defaultDesktopWallpaperPreference.wallpaperId,
            }
          : current,
      );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="settings-window">
        <DialogHeader className="settings-titlebar">
          <DialogTitle className="settings-window-title">
            <Settings2 aria-hidden="true" />
            Settings
          </DialogTitle>
          <DialogDescription className="sr-only">
            Make Softbox yours and see how your workspace is running.
          </DialogDescription>
        </DialogHeader>
        <Tabs
          orientation="vertical"
          value={tab}
          onValueChange={(value) => selectCategory(String(value))}
          className="settings-layout"
        >
          <aside className="settings-sidebar">
            <TabsList
              aria-label="Settings categories"
              className="settings-navigation"
            >
              {categories.map(({ id, label, icon: Icon }) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  className={
                    id === "machines"
                      ? "settings-category settings-category--danger"
                      : id === "updates"
                        ? "settings-category settings-category--updates"
                        : "settings-category"
                  }
                >
                  <Icon aria-hidden="true" />
                  {label}
                  {id === "updates" && updates.updateAvailable && (
                    <span className="settings-update-badge" role="status">
                      Update available
                    </span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
          </aside>
          <div className="settings-mobile-navigation">
            <label htmlFor="settings-category-select">Settings category</label>
            <select
              id="settings-category-select"
              value={tab}
              onChange={(event) => selectCategory(event.target.value)}
            >
              {categories.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                  {id === "updates" && updates.updateAvailable
                    ? " (update available)"
                    : ""}
                </option>
              ))}
            </select>
          </div>
          <div ref={contentRef} className="settings-content">
            <div className="settings-page">
              <header className="settings-page-heading">
                <h2>{category.label}</h2>
                <p>{category.description}</p>
              </header>
              <TabsContent value="display" className="space-y-5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="font-medium">Wallpaper</h3>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Changes apply immediately and are saved in this browser.
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    disabled={customWallpaper.busy}
                    size="sm"
                    onClick={() =>
                      setWallpaperPreference(defaultDesktopWallpaperPreference)
                    }
                  >
                    Reset
                  </Button>
                </div>
                <div className="space-y-2 rounded-lg bg-muted/40 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={uploadInput}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      aria-label="Upload wallpaper image"
                      className="hidden"
                      disabled={customWallpaper.loading || customWallpaper.busy}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        if (file) void upload(file);
                      }}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={customWallpaper.loading || customWallpaper.busy}
                      onClick={() => uploadInput.current?.click()}
                    >
                      {customWallpaper.busy
                        ? "Saving…"
                        : customWallpaper.wallpaper
                          ? "Replace image"
                          : "Upload image"}
                    </Button>
                    {customWallpaper.wallpaper && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={customWallpaper.busy}
                        onClick={() => void removeUpload()}
                      >
                        Remove image
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Saved on this device. JPG, PNG, or WebP, up to 20 MB. Images
                    stay in this browser and are removed if you clear its site
                    data.
                  </p>
                  {customWallpaper.loading && (
                    <p role="status" className="text-xs text-muted-foreground">
                      Loading your wallpaper…
                    </p>
                  )}
                  {customWallpaper.error && (
                    <p role="alert" className="text-sm text-rose-400">
                      {customWallpaper.error}
                    </p>
                  )}
                </div>
                <div className="aspect-[21/9] overflow-hidden rounded-lg bg-black">
                  <img
                    src={activeWallpaper.src}
                    alt={`${activeWallpaper.label} wallpaper preview`}
                    className={`h-full w-full ${wallpaperPreference.fit === "contain" ? "object-contain" : "object-cover"}`}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {wallpapers.map((wallpaper) => {
                    const selected =
                      wallpaper.id === wallpaperPreference.wallpaperId;
                    return (
                      <Button
                        key={wallpaper.id}
                        disabled={customWallpaper.busy}
                        variant="secondary"
                        aria-pressed={selected}
                        aria-label={`${wallpaper.label} wallpaper`}
                        onClick={() =>
                          setWallpaperPreference((current) => ({
                            ...current,
                            wallpaperId: wallpaper.id,
                          }))
                        }
                        className="relative block h-auto overflow-hidden p-0 text-left"
                      >
                        <img
                          src={wallpaper.src}
                          alt=""
                          className="aspect-[16/10] w-full object-cover"
                        />
                        <span className="flex items-center justify-between p-2 text-xs">
                          {wallpaper.label}
                          {selected && <Check className="size-3.5" />}
                        </span>
                      </Button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg bg-muted/40 p-4">
                  <div>
                    <h3 className="font-medium">Image fit</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Fill the screen or show the entire image.
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {(["cover", "contain"] as const).map((fit) => (
                      <Button
                        key={fit}
                        size="sm"
                        variant={
                          wallpaperPreference.fit === fit
                            ? "secondary"
                            : "ghost"
                        }
                        aria-pressed={wallpaperPreference.fit === fit}
                        onClick={() =>
                          setWallpaperPreference((current) => ({
                            ...current,
                            fit,
                          }))
                        }
                      >
                        {fit === "cover" ? "Cover" : "Contain"}
                      </Button>
                    ))}
                  </div>
                </div>
              </TabsContent>
              <TabsContent value="general" className="space-y-5">
                <div>
                  <h3 className="font-medium">Desktop preferences</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Saved for this browser.
                  </p>
                </div>
                <div className="rounded-lg bg-muted/40">
                  {(
                    [
                      {
                        key: "showAppNames",
                        label: "Show app names",
                        detail: "Display names beneath desktop icons.",
                      },
                      {
                        key: "reduceMotion",
                        label: "Reduce animations",
                        detail:
                          "Keep shell transitions and animations to a minimum.",
                      },
                    ] as const
                  ).map((option) => (
                    <div
                      key={option.key}
                      className="flex items-center justify-between gap-5 p-4"
                    >
                      <div>
                        <label
                          htmlFor={`setting-${option.key}`}
                          className="text-sm font-medium"
                        >
                          {option.label}
                        </label>
                        <p
                          id={`setting-${option.key}-help`}
                          className="mt-1 text-xs text-muted-foreground"
                        >
                          {option.detail}
                        </p>
                      </div>
                      <Switch
                        id={`setting-${option.key}`}
                        aria-describedby={`setting-${option.key}-help`}
                        checked={preferences[option.key]}
                        onCheckedChange={(checked) =>
                          setPreferences((current) => ({
                            ...current,
                            [option.key]: checked,
                          }))
                        }
                      />
                    </div>
                  ))}
                </div>
              </TabsContent>
              <TabsContent value="system">
                <SystemSettings active={tab === "system"} />
              </TabsContent>
              <TabsContent value="machines" className="space-y-5">
                <MachineSettings />
                <ConnectionSettings section="machines" />
              </TabsContent>
              <TabsContent value="harness" className="space-y-5">
                <ConnectionSettings
                  section="harnesses"
                  onOpenUpdates={() => selectCategory("updates")}
                />
              </TabsContent>
              <TabsContent value="updates" className="space-y-5">
                <UpdateSettings state={updates} />
              </TabsContent>
              <TabsContent value="features" className="space-y-5">
                <ConnectionSettings section="features" />
              </TabsContent>
              <TabsContent value="personalization" className="space-y-5">
                <div>
                  <h3 className="font-medium">Personalization</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Lorem ipsum dolor sit amet, consectetur adipiscing elit.
                  </p>
                </div>
                <p className="text-sm text-muted-foreground">
                  Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed
                  do eiusmod tempor incididunt ut labore et dolore magna aliqua.
                  Ut enim ad minim veniam, quis nostrud exercitation ullamco
                  laboris nisi ut aliquip ex ea commodo consequat.
                </p>
                <p className="text-sm text-muted-foreground">
                  Duis aute irure dolor in reprehenderit in voluptate velit esse
                  cillum dolore eu fugiat nulla pariatur. Excepteur sint
                  occaecat cupidatat non proident, sunt in culpa qui officia
                  deserunt mollit anim id est laborum.
                </p>
              </TabsContent>
            </div>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
