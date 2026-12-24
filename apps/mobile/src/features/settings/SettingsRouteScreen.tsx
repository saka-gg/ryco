import { useNavigation } from "@react-navigation/native";
import Constants from "expo-constants";
import { useMemo, useSyncExternalStore } from "react";
import { ScrollView } from "react-native";

import {
  readCachedMobileHubProfile,
  subscribeMobileHubProfile,
} from "@ryco/mobile-core/hostedHub/hubProfile";
import { MAIN_TABS } from "@ryco/mobile-core/features/navigation/model/mainTabs";
import {
  TabLargeTitle,
  useLargeTitleCollapse,
  useTabStackHeader,
} from "../../navigation/tabs/TabScreenChrome";
import { readMobileHostedConfig } from "../../platform/config";
import { useHomeEnvironments } from "../home/useHomeEnvironments";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import {
  buildSettingsSections,
  buildSettingsSummary,
  settingsSummaryHub,
  type SettingsListTarget,
} from "@ryco/mobile-core/features/settings/model/settingsListModel";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { useTranslation } from "../../i18n";

/**
 * The Settings tab, after t3code's phone Settings: who and what this phone is
 * connected to at the top, then the settings pages in calm groups, the rarely
 * used ones last. Each page pushes above the tabs.
 */
export function SettingsTabScreen() {
  const t = useTranslation(mobileSettingsMessages);
  const navigation = useNavigation();
  const environments = useHomeEnvironments();
  // Follows the saved Hub profile: the tab stays mounted while Hub and account changes it.
  const cachedHub = useSyncExternalStore(subscribeMobileHubProfile, readCachedMobileHubProfile);
  const buildHubOrigin = useMemo(() => readMobileHostedConfig()?.hubOrigin ?? null, []);
  const hub = settingsSummaryHub(cachedHub, buildHubOrigin);
  const summary = buildSettingsSummary(
    {
      hub,
      machines: {
        total: environments.length,
        connected: environments.filter((environment) => environment.connectionState === "connected")
          .length,
      },
    },
    t,
  );
  const sections = useMemo(
    () => buildSettingsSections({ version: Constants.expoConfig?.version ?? null }, t),
    [t],
  );
  const { collapsed, onScroll } = useLargeTitleCollapse();
  useTabStackHeader({ title: collapsed ? MAIN_TABS.Settings.title : "" });

  const open = (target: SettingsListTarget) => navigation.navigate(target as never);

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-screen"
      contentContainerStyle={{ paddingTop: 4, paddingBottom: 40 }}
      onScroll={onScroll}
      scrollEventThrottle={16}
    >
      <TabLargeTitle title={MAIN_TABS.Settings.title} />
      <SettingsSection>
        <SettingsRow
          first
          icon="person.crop.circle"
          label={summary.hubLabel}
          detail={summary.hubDetail ?? undefined}
          onPress={() => open("SettingsHub")}
        />
        {/* The one way into machines: each machine's page holds its connection, its own
            settings, its access and security. */}
        <SettingsRow
          icon="desktopcomputer"
          label={t("list.machines")}
          value={summary.machinesValue}
          onPress={() => open("Connections")}
        />
      </SettingsSection>
      {sections.map((section) => (
        <SettingsSection key={section.key} title={section.title}>
          {section.rows.map((row, index) => (
            <SettingsRow
              key={row.id}
              first={index === 0}
              icon={row.icon}
              label={row.label}
              value={row.value}
              onPress={() => open(row.id)}
            />
          ))}
        </SettingsSection>
      ))}
    </ScrollView>
  );
}
