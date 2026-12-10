import { revealThreadWhileSharing, setSharingMode } from "../../sharingMode";
import { Button } from "../ui/button";

/**
 * Covers a private thread on screen while sharing mode is on (docs/sharing-mode.md). Loaded on
 * first use; `PaneThreadAvailability` renders nothing of the thread until it is ready.
 */
export function SharingModeCurtain({ threadKey }: { readonly threadKey: string }) {
  return (
    <div
      className="m-auto flex max-w-sm flex-col items-center gap-3 p-4 text-center text-sm text-muted-foreground"
      role="status"
    >
      <p>This thread has a tag you hide while sharing your screen.</p>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => revealThreadWhileSharing(threadKey)}>
          Show anyway
        </Button>
        <Button size="sm" variant="outline" onClick={() => setSharingMode(false)}>
          Turn off sharing mode
        </Button>
      </div>
    </div>
  );
}
