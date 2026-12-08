import type { ReactElement } from "react";
import { Grid2x2, Settings, Plus } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@shell/components/ui/context-menu";

type ShellDesktopContextMenuProps = {
  canCreateApp?: boolean;
  onOpenSettings: () => void;
  onCreateApp?: () => void;
  onOpenApps: () => void;
  children: ReactElement;
};

export function ShellDesktopContextMenu({
  canCreateApp = false,
  onOpenSettings,
  onCreateApp,
  onOpenApps,
  children,
}: ShellDesktopContextMenuProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent className="w-52">
        <ContextMenuItem onClick={onOpenApps}>
          <Grid2x2 />
          Open App Switcher
        </ContextMenuItem>
        {canCreateApp && onCreateApp ? (
          <ContextMenuItem onClick={onCreateApp}>
            <Plus />
            Create App
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem onClick={onOpenSettings}>
          <Settings />
          Settings
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
