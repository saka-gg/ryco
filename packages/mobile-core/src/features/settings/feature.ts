import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { useStore } from "@ryco/client-runtime/state/threads";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { settingsContract } from "./contract.ts";
import { resolveAppearance, resolveAppearancePreferences } from "./model/appearancePreferences.ts";
import { createSettingsPages } from "./pages.ts";
import { hiddenChat } from "./sharingMode.ts";
import { createProviderSignIns } from "./signIn.ts";

const changeFailure = failureOf(settingsContract.commands.change);
const refreshFailure = failureOf(settingsContract.commands.refresh);

export function settingsFeature(core: PhoneCore): Feature {
  const { preferences, settings } = core;
  const { sharingMode } = settings;
  const pages = createSettingsPages(core);
  const signIns = createProviderSignIns(core);

  return implementFeature(settingsContract, {
    topics: {
      page: pages.source,
      look: () => ({
        read: () => {
          const chosen = preferences.getPreferencesSnapshot();
          const look = resolveAppearance(resolveAppearancePreferences(chosen));
          return {
            state: {
              isKnown:
                preferences.isPreferencesHydrated() && !preferences.arePreferencesUnreadable(),
              theme: chosen.theme ?? "system",
              baseFontSize: look.baseFontSize,
              codeFontSize: look.codeFontSize,
              terminalFontSize: look.terminalFontSize,
              wrapsCode: look.codeWordBreak,
              hidesWhitespace: chosen.diffHidesWhitespace === true,
              streamHaptics: preferences.isStreamHapticsEnabled(),
              language: i18n.getSnapshot().selection.locale,
            },
            lists: {},
          };
        },
        subscribe: (changed) =>
          subscribeAll([preferences.subscribePreferences, i18n.subscribe], changed),
      }),
      signIn: signIns.source,
      chatPrivacy: (chat) => ({
        read: () => ({
          state: {
            hidden: sharingMode.isHidden(chat) ? hiddenChat() : null,
          },
          lists: {},
        }),
        subscribe: (changed) =>
          subscribeAll(
            [sharingMode.subscribe, (listener) => useStore.subscribe(listener), i18n.subscribe],
            changed,
          ),
      }),
      licenseTexts: () => ({
        read: () => {
          const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
          return {
            state: {
              title: t("about.licenses"),
              intro: t("licenses.intro"),
              searchPlaceholder: t("licenses.searchPlaceholder"),
              searchLabel: t("licenses.searchLabel"),
              noMatch: t("licenses.noMatch"),
              noMatchDetail: t("licenses.noMatchDetail"),
              unavailable: t("licenses.unavailable"),
              unavailableDetail: t("licenses.unavailableDetail"),
              source: t("licenses.source"),
              sourceHint: t("licenses.sourceHint"),
            },
            lists: {},
          };
        },
        subscribe: i18n.subscribe,
      }),
    },
    commands: {
      change: async ({ row, change, ...reference }) => {
        const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
        const act = pages.find(reference, row, change);
        if (act === null) {
          throw changeFailure("not-offered", t("change.notOffered"));
        }
        try {
          return { isDone: (await act()) === "done" };
        } catch (error) {
          throw changeFailure(
            "failed",
            error instanceof Error ? error.message : t("change.failedDetail"),
            error,
          );
        }
      },
      refresh: async (reference) => {
        try {
          await pages.refresh(reference);
          return {};
        } catch (error) {
          const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
          const message = error instanceof Error ? error.message : t("change.failedDetail");
          throw refreshFailure("failed", message, error);
        }
      },
      search: ({ text, ...reference }) => {
        pages.search(reference, text);
        return {};
      },
      runSignIn: async (action) => {
        await signIns.run(action);
        return {};
      },
      showHiddenChat: (chat) => {
        sharingMode.showAnyway(chat);
        return {};
      },
      reportDevice: (device) => {
        settings.reportDevice(device);
        return {};
      },
      reportVoices: ({ voices }) => {
        settings.voices.write(voices);
        return {};
      },
      recordCrash: async (crash) => {
        await settings.crashLog.record(crash);
        return {};
      },
    },
  });
}
