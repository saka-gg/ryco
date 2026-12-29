import { i18n } from "@ryco/client-runtime/i18n";
import { mobileAutomationsMessages } from "@ryco/client-runtime/i18n/messages/mobileAutomations";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { subscribeAll } from "../../../bridge/source.ts";
import {
  readCachedMobileHubProfile,
  subscribeMobileHubProfile,
} from "../../../hostedHub/hubProfile.ts";
import { machineText } from "../machineSettings.ts";
import {
  buildSettingsSections,
  buildSettingsSummary,
  settingsSummaryHub,
  type SettingsListTarget,
} from "../model/settingsListModel.ts";
import { openRow, type RowTarget, type SettingsCore, type SettingsPage } from "../page.ts";

const ROUTES = {
  SettingsHub: "hub",
  Connections: "machines",
  SettingsAppearance: "appearance",
  SettingsNotifications: "notifications",
  SettingsInbox: "inbox",
  SettingsProviderAccounts: "provider-accounts",
  SettingsWorkspace: "workspace",
  SettingsArchived: "archived",
  SettingsClientStorage: "storage",
  SettingsDiagnostics: "diagnostics",
  SettingsAbout: "about",
} as const satisfies Record<
  SettingsListTarget,
  Extract<RowTarget, { readonly kind: "route" }>["route"]
>;

const to = (target: SettingsListTarget) =>
  ({ id: ROUTES[target], target: { kind: "route", route: ROUTES[target] } }) as const;

/** The Settings tab: the account and the machines, then every page. */
export function rootPage({ platform, settings }: SettingsCore): SettingsPage {
  const { hosted, appVersion } = platform.hub.build();
  return {
    read: () => {
      const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
      const { nodes } = settings.machines.read();
      const summary = buildSettingsSummary(
        {
          hub: settingsSummaryHub(readCachedMobileHubProfile(), hosted?.hubOrigin ?? null),
          machines: {
            total: nodes.length,
            connected: nodes.filter((node) => node.connectionState === "connected").length,
          },
        },
        t,
      );
      const automations = openRow({
        id: "automations",
        target: { kind: "route", route: "automations" },
        symbol: "calendar.badge.clock",
        label: i18n.translator(i18n.getSnapshot(), mobileAutomationsMessages)("title.list"),
      });
      return {
        title: t("list.title"),
        sections: [
          {
            id: "summary",
            rows: [
              openRow({
                ...to("SettingsHub"),
                id: "account",
                symbol: "person.crop.circle",
                label: summary.hubLabel,
                detail: summary.hubDetail,
              }),
              openRow({
                ...to("Connections"),
                symbol: "desktopcomputer",
                label: t("list.machines"),
                value: summary.machinesValue,
              }),
              openRow({
                id: "updates",
                symbol: "arrow.down.circle",
                label: machineText()("updates.title"),
                target: { kind: "sheet", page: "updates", environmentId: null, projectId: null },
              }),
            ],
          },
          ...buildSettingsSections({ version: appVersion }, t).map((section) => ({
            id: section.key,
            title: section.title,
            rows: [
              // This app's own way to them; Expo lists them on its Tasks tab.
              ...(section.key === "agents" ? [automations] : []),
              ...section.rows.map((row) =>
                openRow({ ...to(row.id), symbol: row.icon, label: row.label, value: row.value }),
              ),
            ],
          })),
        ],
      };
    },
    subscribe: (changed) =>
      subscribeAll([settings.machines.subscribe, subscribeMobileHubProfile], changed),
  };
}
