import {
  isFullThreadEntry,
  selectSidebarThreadsAcrossEnvironments,
  setPrivateThreadTag,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { collectThreadTags, hasThreadTag, threadTagKey } from "@ryco/shared/threadTags";

import { switchRow, type PageSection, type SettingsCore } from "../page.ts";

/** The tags threads carry, and the hidden ones no thread carries any more. */
export function sharingTags(privateTags: ReadonlyArray<string>): ReadonlyArray<string> {
  const threads = selectSidebarThreadsAcrossEnvironments(useStore.getState());
  const inUse = collectThreadTags(threads.filter(isFullThreadEntry)).map((usage) => usage.tag);
  return [...inUse, ...privateTags.filter((tag) => !hasThreadTag(inUse, tag))];
}

/** Sharing mode and the tags it hides on this phone (docs/sharing-mode.md). */
export function sharingModeSection({ preferences, settings }: SettingsCore): PageSection {
  const chosen = preferences.getPreferencesSnapshot();
  const isCaptured = settings.sharingMode.isCaptured();
  const privateTags = chosen.privateThreadTags ?? [];
  const tags = sharingTags(privateTags);
  return {
    id: "sharing",
    title: "Sharing mode",
    footer:
      tags.length > 0
        ? "Threads with a switched-on tag leave Home, the Inbox, Search and the Live Activity while sharing mode is on, and their alerts say “Private thread”."
        : "No thread has a tag yet. Tag threads, then choose here which tags to hide.",
    rows: [
      switchRow({
        id: "sharing-mode",
        label: "Sharing mode",
        detail: isCaptured
          ? "On while this iPhone's screen is recorded, mirrored or shared."
          : "Turns on by itself while this iPhone's screen is recorded, mirrored or shared. Turn it on here to hide threads at other times.",
        isOn: chosen.sharingMode === true || isCaptured,
        isEnabled: !isCaptured,
        set: (sharingMode) => {
          preferences.updatePreferences({ sharingMode });
          settings.sharingMode.forgetShownIfOff();
        },
      }),
      ...tags.map((tag) =>
        switchRow({
          id: `tag.${threadTagKey(tag)}`,
          label: `Hide “${tag}”`,
          isOn: hasThreadTag(privateTags, tag),
          set: (hidden) =>
            preferences.updatePreferences({
              privateThreadTags: [
                ...setPrivateThreadTag(
                  preferences.getPreferencesSnapshot().privateThreadTags ?? [],
                  tag,
                  hidden,
                ),
              ],
            }),
        }),
      ),
    ],
  };
}
