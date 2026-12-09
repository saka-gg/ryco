import type { ScopedThreadRef } from "@ryco/contracts";
import { GUEST_SHARE_WS_METHODS } from "@ryco/contracts/guest-share";
import { UsersIcon } from "lucide-react";

import { useGuestShareDialogStore } from "../components/chat/guestShare/useGuestShareState";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { useHostedRpcCapability } from "../hostedHub/capabilities";

/** "Share thread with a guest…": opens the active thread's guest-sharing dialog. */
export function useGuestShareAction(thread: ScopedThreadRef | null): CommandPaletteActionItem {
  const capability = useHostedRpcCapability(
    GUEST_SHARE_WS_METHODS.subscribe,
    thread?.environmentId ?? null,
  );
  const open = useGuestShareDialogStore((state) => state.open);
  return {
    kind: "action",
    value: "action:share-thread-with-guest",
    title: "Share thread with a guest…",
    searchTerms: ["share", "guest", "link", "invite", "watch"],
    icon: <UsersIcon className={ITEM_ICON_CLASS} />,
    disabled: !thread || !capability.allowed,
    run: async () => {
      if (thread) open(thread);
    },
  };
}
