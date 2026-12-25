import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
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
  const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
  const chosen = preferences.getPreferencesSnapshot();
  const isCaptured = settings.sharingMode.isCaptured();
  const privateTags = chosen.privateThreadTags ?? [];
  const tags = sharingTags(privateTags);
  return {
    id: "sharing",
    title: t("sharing.title"),
    footer: tags.length > 0 ? t("sharing.footer") : t("sharing.noTags"),
    rows: [
      switchRow({
        id: "sharing-mode",
        label: t("sharing.title"),
        detail: isCaptured ? t("sharing.captured") : t("sharing.detail"),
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
          label: t("sharing.hideTag", { tag }),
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
