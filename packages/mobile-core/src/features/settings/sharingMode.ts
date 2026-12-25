import {
  isSharingModeActive,
  isThreadHiddenWhileSharing,
  selectSidebarThreadSummaryByRef,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import type { PreferencesStore } from "../../preferences/preferences.ts";
import { resolveSharingPrivacy } from "./model/sharingPrivacy.ts";

/** What an open chat shows instead of itself. */
export const HIDDEN_CHAT = {
  title: "Hidden while sharing",
  detail: "This chat has a tag you hide while your screen is shared or recorded.",
  showLabel: "Show anyway",
};

const NOTHING_SHOWN: ReadonlySet<string> = new Set();

interface ChatReference {
  readonly environmentId: string;
  readonly threadId: string;
}

const refOf = ({ environmentId, threadId }: ChatReference) =>
  scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId));

/**
 * Sharing mode (docs/sharing-mode.md): on while iOS reports the screen as recorded, mirrored or
 * shared, or while the person turned it on. The rule itself is the client runtime's
 * (`createSharingPrivacy`).
 */
export function createSharingMode(preferences: PreferencesStore) {
  const captured = createCell(false);
  /** Private chats the person chose to show anyway while this sharing lasts. */
  const shown = createCell(NOTHING_SHOWN);

  const isOn = (isCaptured: boolean) =>
    isSharingModeActive({
      manual: preferences.getPreferencesSnapshot().sharingMode === true,
      captured: isCaptured,
    });
  const forgetShownIfOff = () => {
    if (!isOn(captured.read())) shown.write(NOTHING_SHOWN);
  };

  const privacyOf = derived(resolveSharingPrivacy);
  const privacy = () =>
    privacyOf({
      isUnreadable: preferences.arePreferencesUnreadable(),
      isActive: isOn(captured.read()),
      privateTags: preferences.getPreferencesSnapshot().privateThreadTags ?? [],
    });

  return {
    isCaptured: captured.read,
    setCaptured: (next: boolean) => {
      captured.write(next);
      forgetShownIfOff();
    },
    /** Call after the switch went off. */
    forgetShownIfOff,
    privacy,
    showAnyway: (chat: ChatReference) => {
      shown.write(new Set([...shown.read(), scopedThreadKey(refOf(chat))]));
    },
    /** Whether the open chat must not be drawn now. Its tags are the threads store's. */
    isHidden: (chat: ChatReference): boolean => {
      const ref = refOf(chat);
      const summary = selectSidebarThreadSummaryByRef(useStore.getState(), ref);
      return (
        summary !== undefined &&
        isThreadHiddenWhileSharing(summary, privacy()) &&
        !shown.read().has(scopedThreadKey(ref))
      );
    },
    /** Changes of the mode, its tags and what is shown anyway. */
    subscribe: (listener: () => void) =>
      subscribeAll(
        [captured.subscribe, shown.subscribe, preferences.subscribePreferences],
        listener,
      ),
  };
}

export type SharingMode = ReturnType<typeof createSharingMode>;
