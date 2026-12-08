import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "./components/ui/dialog";
import { PerformancePanel } from "./PerformancePanel";
export function PerformanceDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Task Manager</DialogTitle>
          <DialogDescription>
            Live resource usage and background work.
          </DialogDescription>
        </DialogHeader>
        <PerformancePanel active />
      </DialogContent>
    </Dialog>
  );
}
