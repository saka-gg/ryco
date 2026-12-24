import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { plainRow, switchRow, type SettingsCore, type SettingsPage } from "../page.ts";
import { createDeviceCache, DEVICE_CACHE_FOOTER } from "./deviceCache.ts";

/** What this phone keeps. */
export function storagePage(core: SettingsCore): SettingsPage {
  const { preferences } = core;
  const cache = createDeviceCache(core);
  return {
    read: () => {
      const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
      const title = t("list.storage");
      if (!preferences.isPreferencesHydrated()) {
        return { title, loading: t("storage.loading"), sections: [] };
      }
      const chosen = preferences.getPreferencesSnapshot();
      return {
        title,
        footer: DEVICE_CACHE_FOOTER,
        sections: [
          {
            id: "device",
            title: t("storage.title"),
            rows: [
              switchRow({
                id: "group-projects",
                label: t("storage.groupByRepository"),
                isOn: chosen.projectGroupingEnabled !== false,
                set: (projectGroupingEnabled) =>
                  preferences.updatePreferences({ projectGroupingEnabled }),
              }),
              switchRow({
                id: "keep-conversations",
                label: t("storage.keepConversations"),
                detail: t("storage.savedPatches"),
                isOn: preferences.isThreadContentCacheEnabled(),
                set: (rememberThreadContent) =>
                  preferences.updatePreferences({ rememberThreadContent }),
              }),
              plainRow({
                id: "base-font",
                label: t("appearance.baseFont"),
                value: chosen.baseFontSize
                  ? t("appearance.points", { size: chosen.baseFontSize })
                  : t("storage.default"),
              }),
            ],
          },
          ...cache.read(),
        ],
      };
    },
    subscribe: cache.subscribe,
  };
}
