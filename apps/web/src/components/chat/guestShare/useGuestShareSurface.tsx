import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { UsersIcon } from "lucide-react";
import { useMemo } from "react";

import { Button } from "../../ui/button";
import type { ComposerBannerStackItem } from "../ComposerBannerStack";
import { GuestShareDialog } from "./GuestShareDialog";
import { guestShareBannerTitle, summarizeGuestShares } from "./guestShare.logic";
import { useGuestShareDialogStore, useGuestShareState } from "./useGuestShareState";

/**
 * The owner's guest sharing for the open thread: one live subscription feeds a
 * composer banner (who is watching, what waits for approval) and the dialog.
 * `enabled` is false on the frozen web phone tier and for draft threads.
 */
export function useGuestShareSurface(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly enabled: boolean;
}): { readonly bannerItem: ComposerBannerStackItem | null; readonly dialog: React.ReactNode } {
  const { environmentId, threadId, enabled } = input;
  const shareState = useGuestShareState({ environmentId, threadId, enabled });
  const threadKey = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const dialogOpen = useGuestShareDialogStore((state) => state.openThreadKey === threadKey);
  const openDialog = useGuestShareDialogStore((state) => state.open);
  const closeDialog = useGuestShareDialogStore((state) => state.close);
  const summary = useMemo(() => summarizeGuestShares(shareState.state), [shareState.state]);
  const title = guestShareBannerTitle(summary);
  const waiting = summary.pending.length > 0;

  const bannerItem = useMemo<ComposerBannerStackItem | null>(
    () =>
      title === null
        ? null
        : {
            id: "guest-share",
            variant: waiting ? "warning" : "info",
            icon: <UsersIcon />,
            title,
            actions: (
              <Button
                size="xs"
                variant={waiting ? "default" : "outline"}
                onClick={() => openDialog(scopeThreadRef(environmentId, threadId))}
              >
                {waiting ? "Review" : "Manage"}
              </Button>
            ),
          },
    [environmentId, openDialog, threadId, title, waiting],
  );

  const dialog =
    enabled && dialogOpen ? (
      <GuestShareDialog
        open
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        environmentId={environmentId}
        threadId={threadId}
        shareState={shareState}
      />
    ) : null;

  return { bannerItem, dialog };
}
