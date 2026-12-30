import { undoNoticesWhileSharing } from "@ryco/client-runtime/state/threads";

import { readSharingPrivacy, useSharingModeStore } from "./sharingMode";
import { setSidebarUndoNoticeFilter } from "./sidebarUndo";
import { selectSidebarThreadSummaryByRef, useStore } from "./store";

/**
 * The notices with Undo name no private thread while sharing mode is on (docs/sharing-mode.md).
 * Imported by the shell that shows them.
 */
function followSharingMode() {
  setSidebarUndoNoticeFilter((notices) =>
    undoNoticesWhileSharing(notices, readSharingPrivacy(), (target) =>
      selectSidebarThreadSummaryByRef(useStore.getState(), target),
    ),
  );
}

followSharingMode();
useSharingModeStore.subscribe(followSharingMode);
