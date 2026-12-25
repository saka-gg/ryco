import {
  i18n,
  isLocaleCode,
  localeDefinition,
  resolveLocaleSelection,
  SUPPORTED_LOCALES,
  SYSTEM_LANGUAGE,
} from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { settingsAppearanceMessages } from "@ryco/client-runtime/i18n/messages/settingsAppearance";
import {
  APP_ICON_MARK_PATH,
  APP_ICON_PREVIEW_TILE,
  APP_ICON_VARIANT_SPECS,
  APP_ICON_VARIANTS,
  iosAlternateAppIconName,
} from "@ryco/shared/appIcon";

import type { Preferences } from "../../../preferences/preferences.ts";
import {
  MAX_BASE_FONT_SIZE,
  MAX_CODE_FONT_SIZE,
  MIN_BASE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  resolveAppearance,
  resolveAppearancePreferences,
  stepBaseFontSize,
  stepCodeFontSize,
} from "../model/appearancePreferences.ts";
import {
  appIconsRow,
  choiceRow,
  stepRow,
  switchRow,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";
import { readAloudSection } from "./readAloud.ts";

const THEMES = ["system", "light", "dark"] as const;
/** The icon grid of `@ryco/shared/appIcon`. */
const ICON_GRID = 1024;

export function appearancePage({ preferences, settings }: SettingsCore): SettingsPage {
  const update = (patch: Partial<Preferences>) => preferences.updatePreferences(patch);
  return {
    read: () => {
      const snapshot = i18n.getSnapshot();
      const t = i18n.translator(snapshot, mobileSettingsMessages);
      const tAppearance = i18n.translator(snapshot, settingsAppearanceMessages);
      const title = t("list.appearance");
      if (!preferences.isPreferencesHydrated()) {
        return { title, loading: t("appearance.loading"), sections: [] };
      }
      const chosen = preferences.getPreferencesSnapshot();
      const look = resolveAppearance(resolveAppearancePreferences(chosen));
      const theme = chosen.theme ?? "system";
      const choice = (isSelected: boolean) => ({
        isSelected,
        value: isSelected ? t("row.selected") : null,
      });
      // A language this build lacks (a newer build's) shows as what it resolves to: the device's.
      const language =
        chosen.language !== undefined && isLocaleCode(chosen.language)
          ? chosen.language
          : SYSTEM_LANGUAGE;
      const deviceLanguage = localeDefinition(
        resolveLocaleSelection(SYSTEM_LANGUAGE, settings.languages()).locale,
      ).endonym;
      return {
        title,
        sections: [
          {
            id: "theme",
            title: tAppearance("colorMode.title"),
            rows: THEMES.map((option) =>
              choiceRow({
                id: `theme.${option}`,
                label: tAppearance(`colorMode.${option}`),
                ...choice(option === theme),
                act: () => update({ theme: option }),
              }),
            ),
          },
          {
            id: "text",
            title: t("appearance.text"),
            rows: [
              stepRow({
                id: "base-font",
                label: t("appearance.baseFont"),
                value: t("appearance.points", { size: look.baseFontSize }),
                canDecrease: look.baseFontSize > MIN_BASE_FONT_SIZE,
                canIncrease: look.baseFontSize < MAX_BASE_FONT_SIZE,
                decreaseLabel: t("appearance.baseFontDecrease"),
                increaseLabel: t("appearance.baseFontIncrease"),
                step: (direction) =>
                  update({ baseFontSize: stepBaseFontSize(look.baseFontSize, direction) }),
              }),
            ],
          },
          {
            id: "code",
            title: t("appearance.code"),
            rows: [
              stepRow({
                id: "code-font",
                label: t("appearance.codeFont"),
                value: t("appearance.points", { size: look.codeFontSize }),
                canDecrease: look.codeFontSize > MIN_CODE_FONT_SIZE,
                canIncrease: look.codeFontSize < MAX_CODE_FONT_SIZE,
                decreaseLabel: t("appearance.codeFontDecrease"),
                increaseLabel: t("appearance.codeFontIncrease"),
                step: (direction) =>
                  update({ codeFontSize: stepCodeFontSize(look.codeFontSize, direction) }),
              }),
              switchRow({
                id: "wrap-code",
                label: t("appearance.wrapCode"),
                isOn: look.codeWordBreak,
                set: (codeWordBreak) => update({ codeWordBreak }),
              }),
            ],
          },
          {
            id: "language",
            title: tAppearance("language.title"),
            footer: tAppearance("language.description"),
            rows: [
              choiceRow({
                id: `language.${SYSTEM_LANGUAGE}`,
                label: tAppearance("language.systemResolved", { language: deviceLanguage }),
                ...choice(language === SYSTEM_LANGUAGE),
                act: () => update({ language: SYSTEM_LANGUAGE }),
              }),
              ...SUPPORTED_LOCALES.map((locale) =>
                choiceRow({
                  id: `language.${locale.code}`,
                  label: locale.endonym,
                  detail:
                    locale.review === "machine" ? tAppearance("language.machineTranslated") : null,
                  ...choice(language === locale.code),
                  act: () => update({ language: locale.code }),
                }),
              ),
            ],
          },
          {
            id: "app-icon",
            title: tAppearance("appIcon.title"),
            footer: tAppearance("appIcon.iphone"),
            rows: [
              appIconsRow("app-icon", tAppearance("appIcon.title"), {
                icons: APP_ICON_VARIANTS.map((variant) => {
                  const label = tAppearance(`appIcon.variant.${variant}.label`);
                  const { tile, mark } = APP_ICON_VARIANT_SPECS[variant];
                  return {
                    id: variant,
                    label,
                    accessibilityLabel: `${label}: ${tAppearance(`appIcon.variant.${variant}.description`)}`,
                    tile,
                    mark,
                    iconName: iosAlternateAppIconName(variant),
                  };
                }),
                markPath: APP_ICON_MARK_PATH,
                gridSize: ICON_GRID,
                tileInset: APP_ICON_PREVIEW_TILE.x,
                tileRadius: APP_ICON_PREVIEW_TILE.radius,
                changeFailed: tAppearance("appIcon.changeFailed"),
                unsupported: t("appearance.iconsUnsupported"),
              }),
            ],
          },
          {
            id: "feel",
            title: t("appearance.feel"),
            rows: [
              switchRow({
                id: "haptics",
                label: t("appearance.haptics"),
                detail: t("appearance.hapticsDetail"),
                isOn: preferences.isStreamHapticsEnabled(),
                set: (streamHaptics) => update({ streamHaptics }),
              }),
            ],
          },
          readAloudSection(preferences, settings.voices.read()),
        ],
      };
    },
    subscribe: settings.voices.subscribe,
  };
}
