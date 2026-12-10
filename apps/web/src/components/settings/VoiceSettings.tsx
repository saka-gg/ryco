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

function languageLabel(tag: string): string {
  try {
    return new Intl.DisplayNames([navigator.language || "en"], { type: "language" }).of(tag) ?? tag;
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

function deviceDescription(desktop: DesktopSpeechState | null, isDesktop: boolean): string {
  if (isDesktop) {
    if (desktop && !desktop.available) {
      return desktop.reason === "unsupported-os"
        ? "Apple Speech needs macOS 26 or later. Choose a service below to dictate on this Mac."
        : "Apple Speech isn't available in this app. Choose a service below to dictate here.";
    }
    return "Apple Speech transcribes on this Mac; your voice never leaves it. The first use of a language may download its model.";
  }
  return browserHasOnDeviceRecognition()
    ? "Your browser recognizes speech on this device; your voice never leaves it. The first use of a language may download its model."
    : "This browser can't recognize speech on the device. Choose a service below to dictate here.";
}

/** Dictation and read aloud on this device. */
export function VoiceSettings({ scope }: { scope?: string }) {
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
      { value: "device", label: isDesktop ? "Apple Speech on this Mac" : "On this device" },
    ];
    if (browserHasRecognitionService()) {
      options.push({ value: "browser-service", label: "Browser speech service" });
    }
    for (const cloud of ["openai", "xai", "openrouter"] as const) {
      options.push({ value: cloud, label: `${voiceCloudProviderName(cloud)} (cloud)` });
    }
    options.push({ value: "off", label: "Off" });
    return options;
  }, [isDesktop]);

  const sourceDescription = (() => {
    if (source === "off") return "The composer shows no microphone button on this device.";
    if (source === "device") return deviceDescription(desktopSpeech, isDesktop);
    if (source === "browser-service") {
      return "Your browser sends your voice to its maker's speech service (Google for Chrome and Edge, Apple for Safari).";
    }
    return `Each finished recording goes from this device to the chat's environment, which sends it to ${voiceCloudProviderName(source)} with the environment's ${VOICE_CLOUD_PROVIDER_KEY_VARIABLES[source]}. Only this device is opted in; the key never leaves the environment.`;
  })();

  const keyStatus = (() => {
    if (!provider || status === null) return null;
    if (status === "unavailable") return "Connect to this device's environment to check its key.";
    const entry = status.cloud.find((candidate) => candidate.provider === provider);
    if (!entry) return null;
    if (entry.keySource === "provider-instance") {
      return `Uses ${entry.keyVariable} from a provider's environment variables.`;
    }
    if (entry.keySource === "server-environment") {
      return `Uses ${entry.keyVariable} from the server's environment.`;
    }
    return `No ${entry.keyVariable} on this environment. Add it to a provider's environment variables in Providers.`;
  })();

  const languageOptions: SettingsSelectOption<string>[] = [
    { value: "auto", label: "Automatic" },
    ...DICTATION_LANGUAGES.map((tag) => ({ value: tag, label: languageLabel(tag) })),
  ];
  if (language && !DICTATION_LANGUAGES.includes(language as (typeof DICTATION_LANGUAGES)[number])) {
    languageOptions.push({ value: language, label: languageLabel(language) });
  }

  const voiceOptions: SettingsSelectOption<string>[] = [
    { value: "default", label: "System default" },
    ...voices.map((candidate) => ({
      value: candidate.voiceURI,
      label: `${candidate.name} (${candidate.lang})${candidate.localService ? "" : " · online"}`,
    })),
  ];

  return (
    <>
      <SettingsSection title="Dictation" owner="client">
        <SettingsRow
          title="Dictate with"
          description={sourceDescription}
          owner="client"
          {...scopeProps}
          status={keyStatus ?? undefined}
          resetAction={
            source !== DEFAULT_UNIFIED_SETTINGS.dictationSource ? (
              <SettingResetButton
                label="dictation"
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
              ariaLabel="Dictate with"
              width="lg"
            />
          }
        />
        {source !== "off" ? (
          <SettingsRow
            title="Language"
            description="Automatic follows your system's preferred languages on the device, and lets a cloud service detect the language."
            owner="client"
            {...scopeProps}
            control={
              <SettingsSelect
                value={language || "auto"}
                onValueChange={(next) =>
                  updateSettings({ dictationLanguage: next === "auto" ? "" : next })
                }
                options={languageOptions}
                ariaLabel="Dictation language"
              />
            }
          />
        ) : null}
        {source === "openrouter" ? (
          <SettingsRow
            title="OpenRouter model"
            description="A speech-to-text model on OpenRouter, such as openai/whisper-large-v3-turbo. Ryco asks OpenRouter for a zero-data-retention route."
            owner="client"
            {...scopeProps}
            control={
              <DraftInput
                value={openRouterModel}
                aria-label="OpenRouter transcription model"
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
        <SettingsSection title="Read aloud" owner="client">
          <SettingsRow
            title="Voice"
            description="Replies are read with your system's voices. Online voices send the text to the browser's maker."
            owner="client"
            {...scopeProps}
            control={
              <SettingsSelect
                value={voice || "default"}
                onValueChange={(next) =>
                  updateSettings({ readAloudVoice: next === "default" ? "" : next })
                }
                options={voiceOptions}
                ariaLabel="Read aloud voice"
                width="lg"
              />
            }
          />
          <SettingsRow
            title="Speed"
            owner="client"
            {...scopeProps}
            control={
              <SettingsSelect
                value={String(rate)}
                onValueChange={(next) => updateSettings({ readAloudRate: Number(next) })}
                options={READ_ALOUD_RATES.map((value) => ({ value, label: `${value}×` }))}
                ariaLabel="Read aloud speed"
                width="sm"
              />
            }
          />
          <SettingsRow
            title="Skip code"
            description="Pass over code blocks instead of reading them out."
            owner="client"
            {...scopeProps}
            control={
              <Switch
                checked={skipCode}
                onCheckedChange={(checked) =>
                  updateSettings({ readAloudSkipCode: Boolean(checked) })
                }
                aria-label="Skip code blocks when reading aloud"
              />
            }
          />
        </SettingsSection>
      ) : null}
    </>
  );
}
