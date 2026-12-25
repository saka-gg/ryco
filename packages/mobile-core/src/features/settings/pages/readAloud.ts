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

const SYSTEM_VOICE = "System default";
const QUALITY = { default: null, enhanced: "Enhanced", premium: "Premium" } as const;

const rateLabel = (rate: number) => `${rate}×`;

/** Read aloud on this device: the voice, the speed and whether code is read. */
export function readAloudSection(
  preferences: PreferencesStore,
  voices: ReadonlyArray<DeviceVoice>,
): PageSection {
  const { rate, voice, skipCode } = preferences.readAloudSettingsOf();
  const rates = READ_ALOUD_RATE_CHOICES.includes(rate)
    ? READ_ALOUD_RATE_CHOICES
    : [...READ_ALOUD_RATE_CHOICES, rate].toSorted((left, right) => left - right);
  return {
    id: "read-aloud",
    title: "Read aloud",
    footer:
      "Replies are read with this iPhone's voices, also while it is set to silent. Add voices in iOS Settings → Accessibility → Spoken Content → Voices.",
    rows: [
      openRow({
        id: "voice",
        label: "Voice",
        // A stored voice this device does not have reads in the system default.
        value: voices.find(({ id }) => id === voice)?.name ?? SYSTEM_VOICE,
        target: { kind: "sheet", page: "voices", environmentId: null, projectId: null },
      }),
      menuRow({
        id: "rate",
        label: "Speed",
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
        label: "Skip code",
        detail: "Pass over code blocks instead of reading them out.",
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
      const voices = settings.voices.read();
      const chosen = voices.find(({ id }) => id === preferences.readAloudSettingsOf().voice);
      const choice = (isSelected: boolean) => ({
        isSelected,
        value: isSelected ? "Selected" : null,
      });
      const languages = [...new Set(voices.map(({ language }) => language))];
      return {
        title: "Read aloud voice",
        sections: [
          {
            id: "system",
            footer: "The system default follows this iPhone's language.",
            rows: [
              choiceRow({
                id: "system",
                label: SYSTEM_VOICE,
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
              .map((voice) =>
                choiceRow({
                  id: `voice.${voice.id}`,
                  label: voice.name,
                  detail: QUALITY[voice.quality],
                  ...choice(voice === chosen),
                  act: choose(voice.id),
                }),
              ),
          })),
        ],
      };
    },
    subscribe: settings.voices.subscribe,
  };
}
