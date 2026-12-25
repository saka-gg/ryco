import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { LoadingScreen } from "../../components/LoadingScreen";
import { useTranslation } from "../../i18n";
import {
  stepBaseFontSize,
  stepCodeFontSize,
} from "@ryco/mobile-core/features/settings/model/appearancePreferences";
import { ReadAloudSettingsSection } from "../readAloud/ReadAloudSettingsSection";
import { AppIconSettings } from "./AppIconSettings";
import { LanguageSettings } from "./LanguageSettings";
import { useAppearancePreferences } from "./appearance/AppearancePreferencesProvider";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { Pressable } from "react-native";
import {
  isStreamHapticsEnabled,
  updatePreferences,
  usePreferences,
} from "../../state/preferencesStore";

function Stepper(props: {
  readonly label: string;
  readonly decreaseLabel: string;
  readonly increaseLabel: string;
  readonly value: number;
  readonly display: string;
  readonly onStep: (direction: -1 | 1) => void;
  readonly first?: boolean;
}) {
  return (
    <View
      className={`flex-row items-center gap-3 px-4 py-3 ${props.first ? "" : "border-t border-border"}`}
    >
      <Text className="flex-1 font-sans text-base text-foreground">{props.label}</Text>
      <Pressable
        onPress={() => props.onStep(-1)}
        accessibilityRole="button"
        accessibilityLabel={props.decreaseLabel}
        className="h-11 w-11 items-center justify-center rounded-full border border-border active:bg-subtle-strong"
      >
        {/* oxlint-disable-next-line ryco/no-untranslated-text -- a minus glyph, labelled above */}
        <Text className="text-lg font-ryco-bold text-foreground">−</Text>
      </Pressable>
      <Text className="w-12 text-center font-mono text-sm text-foreground-muted">
        {props.display}
      </Text>
      <Pressable
        onPress={() => props.onStep(1)}
        accessibilityRole="button"
        accessibilityLabel={props.increaseLabel}
        className="h-11 w-11 items-center justify-center rounded-full border border-border active:bg-subtle-strong"
      >
        {/* oxlint-disable-next-line ryco/no-untranslated-text -- a plus glyph, labelled above */}
        <Text className="text-lg font-ryco-bold text-foreground">+</Text>
      </Pressable>
    </View>
  );
}

export function SettingsAppearanceRouteScreen() {
  const t = useTranslation(mobileSettingsMessages);
  const { appearance, isReady, setBaseFontSize, setCodeFontSize, setCodeWordBreak } =
    useAppearancePreferences();
  const preferences = usePreferences();

  if (!isReady) return <LoadingScreen message={t("appearance.loading")} />;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-screen"
      contentContainerStyle={{ paddingVertical: 12 }}
    >
      <SettingsSection title={t("appearance.text")}>
        <Stepper
          first
          label={t("appearance.baseFont")}
          decreaseLabel={t("appearance.baseFontDecrease")}
          increaseLabel={t("appearance.baseFontIncrease")}
          value={appearance.baseFontSize}
          display={t("appearance.points", { size: appearance.baseFontSize })}
          onStep={(direction) =>
            setBaseFontSize(stepBaseFontSize(appearance.baseFontSize, direction))
          }
        />
      </SettingsSection>
      <SettingsSection title={t("appearance.code")}>
        <Stepper
          first
          label={t("appearance.codeFont")}
          decreaseLabel={t("appearance.codeFontDecrease")}
          increaseLabel={t("appearance.codeFontIncrease")}
          value={appearance.codeFontSize}
          display={t("appearance.points", { size: appearance.codeFontSize })}
          onStep={(direction) =>
            setCodeFontSize(stepCodeFontSize(appearance.codeFontSize, direction))
          }
        />
        <SettingsSwitchRow
          label={t("appearance.wrapCode")}
          value={appearance.codeWordBreak}
          onValueChange={setCodeWordBreak}
        />
      </SettingsSection>
      <LanguageSettings />
      <AppIconSettings />
      <SettingsSection title={t("appearance.feel")}>
        <SettingsSwitchRow
          first
          label={t("appearance.haptics")}
          detail={t("appearance.hapticsDetail")}
          value={isStreamHapticsEnabled(preferences)}
          onValueChange={(streamHaptics) => updatePreferences({ streamHaptics })}
        />
      </SettingsSection>
      <ReadAloudSettingsSection />
    </ScrollView>
  );
}
