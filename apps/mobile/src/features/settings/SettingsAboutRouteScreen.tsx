import { useNavigation } from "@react-navigation/native";
import Constants from "expo-constants";
import { ScrollView } from "react-native";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { useTranslation, type Translator } from "../../i18n";

import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";

function buildStageLabel(t: Translator<typeof mobileSettingsMessages.source>): string {
  const variant = Constants.expoConfig?.extra?.appVariant;
  if (variant === "development") return t("about.build.development");
  if (variant === "preview") return t("about.build.preview");
  return t("about.build.production");
}

export function SettingsAboutRouteScreen() {
  const t = useTranslation(mobileSettingsMessages);
  const navigation = useNavigation();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-screen"
      contentContainerStyle={{ paddingTop: 4, paddingBottom: 40 }}
    >
      <SettingsSection title="Ryco">
        <SettingsRow
          first
          label={t("about.version")}
          value={Constants.expoConfig?.version ?? t("about.unknown")}
        />
        <SettingsRow label={t("about.build")} value={buildStageLabel(t)} />
      </SettingsSection>

      <SettingsSection title={t("about.information")}>
        <SettingsRow
          first
          label={t("list.diagnostics")}
          value={t("about.onDevice")}
          onPress={() => navigation.navigate("SettingsDiagnostics" as never)}
        />
        <SettingsRow label={t("about.privacy")} value={t("about.privacyValue")} />
        <SettingsRow
          label={t("about.licenses")}
          onPress={() => navigation.navigate("SettingsOpenSourceLicenses")}
        />
      </SettingsSection>
    </ScrollView>
  );
}
