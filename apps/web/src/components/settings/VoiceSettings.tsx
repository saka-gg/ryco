import { voiceCloudProviderName } from "@ryco/client-runtime/dictation";
import { READ_ALOUD_RATE_CHOICES } from "@ryco/client-runtime/read-aloud";
import type { DesktopSpeechState } from "@ryco/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";
import {
  dictationCloudProvider,
  VOICE_CLOUD_PROVIDER_KEY_VARIABLES,
  VoiceCloudModelId,
  type DictationSource,
  type VoiceStatus,
} from "@ryco/contracts/voice";
import { Schema } from "effect";
import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import { useEffect, useMemo, useState } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary/context";
import { readEnvironmentConnection } from "../../environments/runtime/service";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import {
  browserHasOnDeviceRecognition,
  browserHasRecognitionService,
  loadDesktopSpeechState,
} from "../../speech/dictationEngines";
import { readAloudSupported, useSystemVoices } from "../../speech/readAloud";
import { useTranslation } from "../../i18n";
import { DraftInput } from "../ui/draft-input";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";

const isCloudModelId = Schema.is(VoiceCloudModelId);

const DICTATION_LANGUAGES = [
  "en-US",
  "en-GB",
  "de-DE",
  "fr-FR",
  "es-ES",
  "it-IT",
  "pt-BR",
  "nl-NL",
  "sv-SE",
  "pl-PL",
  "ru-RU",
  "uk-UA",
  "tr-TR",
  "ja-JP",
  "ko-KR",
  "zh-CN",
  "zh-TW",
  "hi-IN",
] as const;

const READ_ALOUD_RATES = READ_ALOUD_RATE_CHOICES.map(String);

type ChatTranslator = Translator<typeof settingsChatMessages.source>;

/** A language's name in the interface language. */
function languageLabel(tag: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

function useDesktopSpeechState(): DesktopSpeechState | null {
  const [state, setState] = useState<DesktopSpeechState | null>(null);
  useEffect(() => {
    let live = true;
    void loadDesktopSpeechState()?.then((next) => live && setState(next));
    return () => {
      live = false;
    };
  }, []);
  return state;
}

/** Which cloud providers the primary environment holds a key for. */
function useVoiceStatus(enabled: boolean): VoiceStatus | null | "unavailable" {
  const environmentId = usePrimaryEnvironmentId();
  const [status, setStatus] = useState<VoiceStatus | null | "unavailable">(null);
  useEffect(() => {
    if (!enabled || !environmentId) return;
    const connection = readEnvironmentConnection(environmentId);
    if (!connection) {
      setStatus("unavailable");
      return;
    }
    let live = true;
    connection.client.voice.getStatus({}).then(
      (next) => live && setStatus(next),
      () => live && setStatus("unavailable"),
    );
    return () => {
      live = false;
    };
  }, [enabled, environmentId]);
  return status;
}

function deviceDescription(
  desktop: DesktopSpeechState | null,
  isDesktop: boolean,
  t: ChatTranslator,
): string {
  if (isDesktop) {
    if (desktop && !desktop.available) {
      return desktop.reason === "unsupported-os"
        ? t("voice.device.unsupportedOs")
        : t("voice.device.unavailable");
    }
    return t("voice.device.mac");
  }
  return browserHasOnDeviceRecognition()
    ? t("voice.device.browser")
    : t("voice.device.browserUnsupported");
}

/** Dictation and read aloud on this device. */
export function VoiceSettings({ scope }: { scope?: string }) {
  const t = useTranslation(settingsChatMessages);
  const source = useSettings((settings) => settings.dictationSource);
  const language = useSettings((settings) => settings.dictationLanguage);
  const openRouterModel = useSettings((settings) => settings.dictationOpenRouterModel);
  const voice = useSettings((settings) => settings.readAloudVoice);
  const rate = useSettings((settings) => settings.readAloudRate);
  const skipCode = useSettings((settings) => settings.readAloudSkipCode);
  const { updateSettings } = useUpdateSettings();
  const isDesktop = window.desktopBridge !== undefined;
  const desktopSpeech = useDesktopSpeechState();
  const provider = dictationCloudProvider(source);
  const status = useVoiceStatus(provider !== null);
  const voices = useSystemVoices();
  const scopeProps = scope ? { scope } : {};

  const sourceOptions = useMemo(() => {
    const options: SettingsSelectOption<DictationSource>[] = [
      {
        value: "device",
        label: isDesktop ? t("voice.source.deviceMac") : t("voice.source.device"),
      },
    ];
    if (browserHasRecognitionService()) {
      options.push({ value: "browser-service", label: t("voice.source.browserService") });
    }
    for (const cloud of ["openai", "xai", "openrouter"] as const) {
      options.push({
        value: cloud,
        label: t("voice.source.cloud", { provider: voiceCloudProviderName(cloud) }),
      });
    }
    options.push({ value: "off", label: t("voice.source.off") });
    return options;
  }, [isDesktop, t]);

  const sourceDescription = (() => {
    if (source === "off") return t("voice.off");
    if (source === "device") return deviceDescription(desktopSpeech, isDesktop, t);
    if (source === "browser-service") return t("voice.browserService");
    return t("voice.cloud", {
      provider: voiceCloudProviderName(source),
      variable: VOICE_CLOUD_PROVIDER_KEY_VARIABLES[source],
    });
  })();

  const keyStatus = (() => {
    if (!provider || status === null) return null;
    if (status === "unavailable") return t("voice.key.unavailable");
    const entry = status.cloud.find((candidate) => candidate.provider === provider);
    if (!entry) return null;
    if (entry.keySource === "provider-instance") {
      return t("voice.key.providerInstance", { variable: entry.keyVariable });
    }
    if (entry.keySource === "server-environment") {
      return t("voice.key.serverEnvironment", { variable: entry.keyVariable });
    }
    return t("voice.key.missing", { variable: entry.keyVariable });
  })();

  const languageOptions: SettingsSelectOption<string>[] = [
    { value: "auto", label: t("voice.languageAuto") },
    ...DICTATION_LANGUAGES.map((tag) => ({ value: tag, label: languageLabel(tag, t.locale) })),
  ];
  if (language && !DICTATION_LANGUAGES.includes(language as (typeof DICTATION_LANGUAGES)[number])) {
    languageOptions.push({ value: language, label: languageLabel(language, t.locale) });
  }

  const voiceOptions: SettingsSelectOption<string>[] = [
    { value: "default", label: t("voice.voiceDefault") },
    ...voices.map((candidate) => ({
      value: candidate.voiceURI,
      label: t(candidate.localService ? "voice.voiceOption" : "voice.voiceOptionOnline", {
        name: candidate.name,
        lang: candidate.lang,
      }),
    })),
  ];

  return (
    <>
      <SettingsSection title={t("voice.dictation")} owner="client">
        <SettingsRow
          title={t("voice.dictateWith")}
          description={sourceDescription}
          owner="client"
          {...scopeProps}
          status={keyStatus ?? undefined}
          resetAction={
            source !== DEFAULT_UNIFIED_SETTINGS.dictationSource ? (
              <SettingResetButton
                label={t("voice.dictationName")}
                onClick={() =>
                  updateSettings({ dictationSource: DEFAULT_UNIFIED_SETTINGS.dictationSource })
                }
              />
            ) : null
          }
          control={
            <SettingsSelect
              value={source}
              onValueChange={(next) => updateSettings({ dictationSource: next })}
              options={sourceOptions}
              ariaLabel={t("voice.dictateWith")}
              width="lg"
            />
          }
        />
        {source !== "off" ? (
          <SettingsRow
            title={t("voice.language")}
            description={t("voice.languageDescription")}
            owner="client"
            {...scopeProps}
            control={
              <SettingsSelect
                value={language || "auto"}
                onValueChange={(next) =>
                  updateSettings({ dictationLanguage: next === "auto" ? "" : next })
                }
                options={languageOptions}
                ariaLabel={t("voice.languageLabel")}
              />
            }
          />
        ) : null}
        {source === "openrouter" ? (
          <SettingsRow
            title={t("voice.openRouter.title")}
            description={t("voice.openRouter.description")}
            owner="client"
            {...scopeProps}
            control={
              <DraftInput
                value={openRouterModel}
                aria-label={t("voice.openRouter.label")}
                className="w-64"
                onCommit={(next) => {
                  const trimmed = next.trim();
                  if (isCloudModelId(trimmed))
                    updateSettings({ dictationOpenRouterModel: trimmed });
                }}
              />
            }
          />
        ) : null}
      </SettingsSection>
      {readAloudSupported() ? (
        <SettingsSection title={t("voice.readAloud")} owner="client">
          <SettingsRow
            title={t("voice.voice")}
            description={t("voice.voiceDescription")}
            owner="client"
            {...scopeProps}
            control={
              <SettingsSelect
                value={voice || "default"}
                onValueChange={(next) =>
                  updateSettings({ readAloudVoice: next === "default" ? "" : next })
                }
                options={voiceOptions}
                ariaLabel={t("voice.voiceLabel")}
                width="lg"
              />
            }
          />
          <SettingsRow
            title={t("voice.speed")}
            owner="client"
            {...scopeProps}
            control={
              <SettingsSelect
                value={String(rate)}
                onValueChange={(next) => updateSettings({ readAloudRate: Number(next) })}
                options={READ_ALOUD_RATES.map((value) => ({
                  value,
                  label: t("voice.speedOption", { rate: Number(value) }),
                }))}
                ariaLabel={t("voice.speedLabel")}
                width="sm"
              />
            }
          />
          <SettingsRow
            title={t("voice.skipCode")}
            description={t("voice.skipCodeDescription")}
            owner="client"
            {...scopeProps}
            control={
              <Switch
                checked={skipCode}
                onCheckedChange={(checked) =>
                  updateSettings({ readAloudSkipCode: Boolean(checked) })
                }
                aria-label={t("voice.skipCodeLabel")}
              />
            }
          />
        </SettingsSection>
      ) : null}
    </>
  );
}
