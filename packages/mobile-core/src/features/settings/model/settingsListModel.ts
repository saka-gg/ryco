// The Settings tab's list, after t3code's phone Settings (`SettingsRouteScreen.tsx`): a calm
// grouped list, one plain SF Symbol per row, the value on the right and a chevron, an
// account and machines summary at the top, and the rarely used pages grouped at the bottom.
// Pure, so the test can hold that every settings page stays reachable.

import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

type MobileSettingsTranslator = Translator<typeof mobileSettingsMessages.source>;

/**
 * Where a row goes: a settings page pushed above the tabs, or Machines. Every machine's own
 * settings, access and security are on that machine's page in Machines, so the list names
 * machines once: the Machines row at the top.
 */
export type SettingsListTarget =
  | "SettingsHub"
  | "SettingsAppearance"
  | "SettingsNotifications"
  | "SettingsInbox"
  | "SettingsProviderAccounts"
  | "SettingsWorkspace"
  | "SettingsArchived"
  | "SettingsClientStorage"
  | "SettingsDiagnostics"
  | "SettingsAbout"
  | "Connections";

/** SF Symbols, which both apps draw. */
export type SettingsListIcon =
  | "archivebox"
  | "bell.badge"
  | "info.circle"
  | "internaldrive"
  | "paintbrush"
  | "person.crop.circle"
  | "slider.horizontal.3"
  | "stethoscope"
  | "text.bubble";

export interface SettingsListRow {
  readonly id: SettingsListTarget;
  readonly icon: SettingsListIcon;
  readonly label: string;
  readonly value?: string;
}

export interface SettingsListSection {
  readonly key: string;
  /** Absent for the leading and trailing groups, as t3code leaves them. */
  readonly title?: string;
  readonly rows: ReadonlyArray<SettingsListRow>;
}

export interface SettingsSummary {
  /** "Ryco Hub" and its host, or that no Hub is set up. */
  readonly hubLabel: string;
  readonly hubDetail: string | null;
  readonly machinesValue: string;
}

/**
 * The Hub the summary names: the saved profile (cached, `undefined` before storage was read, null
 * once cleared), else the Hub this build is configured for.
 */
export function settingsSummaryHub(
  cached: { readonly label: string; readonly origin: string } | null | undefined,
  buildHubOrigin: string | null,
): { readonly label: string; readonly origin: string } | null {
  if (cached) return cached;
  // oxlint-disable-next-line ryco/no-untranslated-text -- the product name
  return buildHubOrigin ? { label: "Ryco Hub", origin: buildHubOrigin } : null;
}

export function buildSettingsSummary(
  input: {
    readonly hub: { readonly label: string; readonly origin: string } | null;
    readonly machines: { readonly total: number; readonly connected: number };
  },
  t: MobileSettingsTranslator,
): SettingsSummary {
  const { total, connected } = input.machines;
  return {
    hubLabel: input.hub?.label ?? t("summary.noHub"),
    hubDetail: input.hub ? hostOf(input.hub.origin) : t("summary.noHubDetail"),
    machinesValue:
      total === 0
        ? t("summary.machinesNone")
        : connected === total
          ? t("summary.machinesOnline", { count: total })
          : t("summary.machinesSomeOnline", { connected, total }),
  };
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function buildSettingsSections(
  input: { readonly version: string | null },
  t: MobileSettingsTranslator,
): ReadonlyArray<SettingsListSection> {
  return [
    {
      key: "general",
      rows: [
        { id: "SettingsAppearance", icon: "paintbrush", label: t("list.appearance") },
        { id: "SettingsNotifications", icon: "bell.badge", label: t("list.notifications") },
        { id: "SettingsInbox", icon: "text.bubble", label: t("list.chats") },
      ],
    },
    {
      key: "agents",
      title: t("list.agents"),
      rows: [
        {
          id: "SettingsProviderAccounts",
          icon: "person.crop.circle",
          label: t("list.providerAccounts"),
        },
        {
          id: "SettingsWorkspace",
          icon: "slider.horizontal.3",
          label: t("list.newTaskDefaults"),
          value: t("list.perMachine"),
        },
      ],
    },
    {
      key: "more",
      rows: [
        { id: "SettingsArchived", icon: "archivebox", label: t("list.archived") },
        { id: "SettingsClientStorage", icon: "internaldrive", label: t("list.storage") },
        { id: "SettingsDiagnostics", icon: "stethoscope", label: t("list.diagnostics") },
        {
          id: "SettingsAbout",
          icon: "info.circle",
          label: t("list.about"),
          ...(input.version ? { value: input.version } : {}),
        },
      ],
    },
  ];
}
