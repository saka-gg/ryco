import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { READ_ALOUD_RATE_CHOICES } from "@ryco/client-runtime/read-aloud";

import type { PreferencesStore } from "../../../preferences/preferences.ts";
import {
  choiceRow,
  menuRow,
  openRow,
  switchRow,
  type PageSection,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";
import type { DeviceVoice } from "../phoneSettings.ts";
import { rateLabel } from "../../voice/model/rateLabel.ts";

const QUALITY = {
  default: null,
  enhanced: "readAloud.enhanced",
  premium: "readAloud.premium",
} as const;

/** Read aloud on this device: the voice, the speed and whether code is read. */
export function readAloudSection(
  preferences: PreferencesStore,
  voices: ReadonlyArray<DeviceVoice>,
): PageSection {
  const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
  const { rate, voice, skipCode } = preferences.readAloudSettingsOf();
  const rates = READ_ALOUD_RATE_CHOICES.includes(rate)
    ? READ_ALOUD_RATE_CHOICES
    : [...READ_ALOUD_RATE_CHOICES, rate].toSorted((left, right) => left - right);
  return {
    id: "read-aloud",
    title: t("readAloud.title"),
    footer: t("readAloud.footer"),
    rows: [
      openRow({
        id: "voice",
        label: t("readAloud.voice"),
        // A stored voice this device does not have reads in the system default.
        value: voices.find(({ id }) => id === voice)?.name ?? t("readAloud.systemVoice"),
        target: { kind: "sheet", page: "voices", environmentId: null, projectId: null },
      }),
      menuRow({
        id: "rate",
        label: t("readAloud.speed"),
        value: rateLabel(rate),
        choices: rates.map((option) => ({
          id: String(option),
          label: rateLabel(option),
          isSelected: option === rate,
        })),
        choose: (option) => preferences.updatePreferences({ readAloudRate: Number(option) }),
      }),
      switchRow({
        id: "skip-code",
        label: t("readAloud.skipCode"),
        detail: t("readAloud.skipCodeDetail"),
        isOn: skipCode,
        set: (readAloudSkipCode) => preferences.updatePreferences({ readAloudSkipCode }),
      }),
    ],
  };
}

/** The voices by language, in the order the device lists them. */
export function voicesPage({ preferences, settings }: SettingsCore): SettingsPage {
  const choose = (readAloudVoice: string) => () => {
    preferences.updatePreferences({ readAloudVoice });
    return "done" as const;
  };
  return {
    read: () => {
      const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
      const voices = settings.voices.read();
      const chosen = voices.find(({ id }) => id === preferences.readAloudSettingsOf().voice);
      const choice = (isSelected: boolean) => ({
        isSelected,
        value: isSelected ? t("row.selected") : null,
      });
      const languages = [...new Set(voices.map(({ language }) => language))];
      return {
        title: t("readAloud.voices"),
        sections: [
          {
            id: "system",
            footer: t("readAloud.voicesFooter"),
            rows: [
              choiceRow({
                id: "system",
                label: t("readAloud.systemVoice"),
                ...choice(chosen === undefined),
                act: choose(""),
              }),
            ],
          },
          ...languages.map((language) => ({
            id: `language.${language}`,
            title: language,
            rows: voices
              .filter((voice) => voice.language === language)
              .map((voice) => {
                const quality = QUALITY[voice.quality];
                return choiceRow({
                  id: `voice.${voice.id}`,
                  label: voice.name,
                  detail: quality === null ? null : t(quality),
                  ...choice(voice === chosen),
                  act: choose(voice.id),
                });
              }),
          })),
        ],
      };
    },
    subscribe: settings.voices.subscribe,
  };
}
