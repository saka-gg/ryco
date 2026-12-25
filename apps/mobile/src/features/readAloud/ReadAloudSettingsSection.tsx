import { MenuView } from "@react-native-menu/menu";
import { READ_ALOUD_RATE_CHOICES } from "@ryco/client-runtime/read-aloud";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import {
  readAloudSettingsOf,
  updatePreferences,
  usePreferences,
} from "../../state/preferencesStore";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import type { NativeReadAloudVoice } from "@ryco/mobile-core/features/voice/model/nativeReadAloud";
import { readAloudSupported, useReadAloudVoices } from "./readAloud";

const SYSTEM_VOICE_LABEL = "System default";

function rateLabel(rate: number): string {
  return `${rate}×`;
}

function qualityLabel(quality: NativeReadAloudVoice["quality"]): string | undefined {
  if (quality === "premium") return "Premium";
  if (quality === "enhanced") return "Enhanced";
  return undefined;
}

/**
 * Read aloud on this device, as on web: the voice, the speed and whether code is read. Shown
 * only where this build can read aloud (iOS, with the read-aloud module).
 */
export function ReadAloudSettingsSection() {
  const preferences = usePreferences();
  const [choosingVoice, setChoosingVoice] = useState(false);
  const voices = useReadAloudVoices();
  if (!readAloudSupported()) return null;
  const settings = readAloudSettingsOf(preferences);
  const chosenVoice = voices.find((voice) => voice.identifier === settings.voice);
  // A stored voice this device does not have reads in the system default.
  const voiceLabel = chosenVoice?.name ?? SYSTEM_VOICE_LABEL;
  const rates = READ_ALOUD_RATE_CHOICES.includes(settings.rate)
    ? READ_ALOUD_RATE_CHOICES
    : [...READ_ALOUD_RATE_CHOICES, settings.rate].toSorted((a, b) => a - b);

  return (
    <SettingsSection
      title="Read aloud"
      footer="Replies are read with this iPhone's voices, also while it is set to silent. Add voices in iOS Settings → Accessibility → Spoken Content → Voices."
    >
      <SettingsRow first label="Voice" value={voiceLabel} onPress={() => setChoosingVoice(true)} />
      <MenuView
        title="Speed"
        actions={rates.map((rate) => ({
          id: String(rate),
          title: rateLabel(rate),
          state: rate === settings.rate ? "on" : "off",
        }))}
        onPressAction={({ nativeEvent }) =>
          updatePreferences({ readAloudRate: Number(nativeEvent.event) })
        }
      >
        <SettingsRow label="Speed" value={rateLabel(settings.rate)} />
      </MenuView>
      <SettingsSwitchRow
        label="Skip code"
        detail="Pass over code blocks instead of reading them out."
        value={settings.skipCode}
        onValueChange={(readAloudSkipCode) => updatePreferences({ readAloudSkipCode })}
      />
      <ReadAloudVoiceSheet
        visible={choosingVoice}
        voices={voices}
        selected={chosenVoice?.identifier ?? ""}
        onSelect={(readAloudVoice) => {
          updatePreferences({ readAloudVoice });
          setChoosingVoice(false);
        }}
        onClose={() => setChoosingVoice(false)}
      />
    </SettingsSection>
  );
}

/** The voices by language, the app's language first, in a page sheet. */
function ReadAloudVoiceSheet(props: {
  readonly visible: boolean;
  readonly voices: ReadonlyArray<NativeReadAloudVoice>;
  /** The chosen voice's identifier; empty for the system default. */
  readonly selected: string;
  readonly onSelect: (identifier: string) => void;
  readonly onClose: () => void;
}) {
  // The voices come ordered by language; each language makes one group.
  const groups: Array<{ language: string; voices: NativeReadAloudVoice[] }> = [];
  for (const voice of props.voices) {
    const last = groups.at(-1);
    if (last && last.language === voice.languageName) last.voices.push(voice);
    else groups.push({ language: voice.languageName, voices: [voice] });
  }
  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1 bg-screen"
        contentContainerStyle={{ paddingTop: 20, paddingBottom: 44 }}
      >
        <View className="flex-row items-center gap-3 px-5">
          <Text className="flex-1 text-xl font-ryco-bold text-foreground">Read aloud voice</Text>
          <Pressable
            accessibilityRole="button"
            onPress={props.onClose}
            className="min-h-11 justify-center px-3"
          >
            <Text className="text-base text-foreground">Done</Text>
          </Pressable>
        </View>
        <SettingsSection footer="The system default follows this iPhone's language.">
          <SettingsRow
            first
            label={SYSTEM_VOICE_LABEL}
            value={props.selected === "" ? "Selected" : undefined}
            onPress={() => props.onSelect("")}
          />
        </SettingsSection>
        {groups.map((group) => (
          <SettingsSection key={group.language} title={group.language}>
            {group.voices.map((voice, index) => {
              const detail = qualityLabel(voice.quality);
              return (
                <SettingsRow
                  key={voice.identifier}
                  first={index === 0}
                  label={voice.name}
                  {...(detail ? { detail } : {})}
                  value={voice.identifier === props.selected ? "Selected" : undefined}
                  onPress={() => props.onSelect(voice.identifier)}
                />
              );
            })}
          </SettingsSection>
        ))}
      </ScrollView>
    </Modal>
  );
}
