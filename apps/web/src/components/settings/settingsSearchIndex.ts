import type { EnvironmentId } from "@ryco/contracts";
import { sourceTranslator, type Translator } from "@ryco/client-runtime/i18n";
import type { settingsMessages } from "@ryco/client-runtime/i18n/messages/settings";
import { settingsSearchMessages } from "@ryco/client-runtime/i18n/messages/settingsSearch";

import { isElectron, isHostedHubMode } from "../../env";
import type { EnvironmentSettingsTargetState } from "../../hooks/useEnvironmentSettingsTarget";
import { isLocalOnboardingClient } from "../onboarding/localOnboarding";
import {
  SETTINGS_DEVICE_PART_TITLES,
  SETTINGS_GROUP_TITLES,
  settingsSection,
  type SettingsDevicePartId,
  type SettingsPageSectionId,
  type SettingsStorage,
} from "./settingsRegistry";
import {
  settingsSectionShown,
  settingsStorageReachable,
  type SettingsReach,
} from "./settingsSections.logic";

export type SettingsDesktopCapability =
  | "appIcon"
  | "cliCommand"
  | "computerUse"
  | "getHubLaunchConfig"
  | "quitShortcut"
  | "setKeepAwakeMode"
  | "setLaunchAtLogin"
  | "windowCapture"
  | "windowTranslucencySupported";

export interface SettingsSearchEntry {
  /** The row's one home. */
  readonly section: SettingsPageSectionId;
  /**
   * Where the row keeps its value, which decides who reaches it. A `device` row
   * shows the device the page shows; a `this-computer` or `desktop` row lives on
   * this app's own device page.
   */
  readonly storage: Exclude<SettingsStorage, "hub">;
  /** A device page row's part. */
  readonly part?: SettingsDevicePartId;
  readonly localOnboardingOnly?: boolean;
  readonly desktopCapability?: SettingsDesktopCapability;
  /** In the language showing; a row's own title, so revealing it by text finds it. */
  readonly title: string;
  readonly description: string;
  /** Extra match terms not present in title/description. */
  readonly keywords?: string;
  /**
   * Everything a query matches: the English text and, in another language, its own as well,
   * so a search in either language finds the row. Defaults to title, description and keywords.
   */
  readonly matchText?: string;
  /** The English title, when `title` is another language's. */
  readonly sourceTitle?: string;
  /** Optional in-panel target revealed after selecting this result. */
  readonly targetId?: string;
}

export type SettingsSearchTranslator = Translator<typeof settingsSearchMessages.source>;

/** An index row's copy is `settingsSearch` `<id>.title`, `<id>.description` and `<id>.keywords`. */
type TitledId<Key> = Key extends `${infer Id}.title` ? Id : never;
type SettingsSearchEntryId = TitledId<keyof typeof settingsSearchMessages.source>;

type SettingsSearchSpec = Omit<
  SettingsSearchEntry,
  "title" | "description" | "keywords" | "matchText"
> & { readonly id: SettingsSearchEntryId };

/** Both languages' text, once each, as `matchText`. */
export function bilingualMatchText(
  shown: ReadonlyArray<string | undefined>,
  english: ReadonlyArray<string | undefined>,
): string {
  const same = shown.every((text, index) => text === english[index]);
  return (same ? shown : [...shown, ...english]).filter(Boolean).join(" ");
}

/**
 * Static search index over the settings surface. Panels are lazy-mounted, so
 * a runtime registry would only ever see the sections the user has already
 * visited — this manifest is the searchable source of truth instead. When a
 * row is added, moved or renamed, change it here; `settingsHomes.test.ts`
 * fails an entry whose section does not keep rows stored where it says.
 */
const SETTINGS_SEARCH_SPECS: ReadonlyArray<SettingsSearchSpec> = [
  {
    id: "project-defaults",
    section: "projects",
    storage: "device",
  },
  {
    id: "welcome-tour",
    section: "about",
    storage: "app",
    localOnboardingOnly: true,
  },
  {
    id: "diff-style",
    section: "source-control",
    storage: "app",
  },
  {
    id: "computer-use",
    section: "device",
    storage: "desktop",
    part: "computer-use",
    desktopCapability: "computerUse",
  },
  {
    id: "browser-use",
    section: "device",
    storage: "desktop",
    part: "computer-use",
    desktopCapability: "computerUse",
  },
  {
    id: "quit-shortcut",
    section: "keybindings",
    storage: "app",
    desktopCapability: "quitShortcut",
  },
  {
    id: "terminal-command",
    section: "projects",
    storage: "app",
    desktopCapability: "cliCommand",
  },
  {
    id: "window-capture",
    section: "chat",
    storage: "app",
    desktopCapability: "windowCapture",
  },
  {
    id: "device-name",
    section: "device",
    storage: "device",
    part: "overview",
    targetId: "Device",
  },
  {
    id: "device-permissions",
    section: "device",
    storage: "device",
    part: "computer-use",
  },
  {
    id: "computer-use-device",
    section: "device",
    storage: "desktop",
    part: "computer-use",
    desktopCapability: "computerUse",
    targetId: "Computer Use",
  },
  {
    id: "auto-settle-inactive-tasks",
    section: "inbox",
    storage: "device",
  },
  {
    id: "time-format",
    section: "appearance",
    storage: "app",
    targetId: "settings-time-format",
  },
  {
    id: "language",
    section: "appearance",
    storage: "app",
    targetId: "settings-language",
  },
  {
    id: "default-editor",
    section: "projects",
    storage: "app",
  },
  {
    id: "diff-line-wrapping",
    section: "source-control",
    storage: "app",
  },
  {
    id: "hide-whitespace-changes",
    section: "source-control",
    storage: "app",
  },
  {
    id: "remote-git-status",
    section: "source-control",
    storage: "app",
  },
  {
    id: "pr-workflow-updates",
    section: "source-control",
    storage: "app",
  },
  {
    id: "pull-request-links-in-chat",
    section: "source-control",
    storage: "app",
  },
  {
    id: "response-streaming",
    section: "chat",
    storage: "device",
    targetId: "shared-setting-responseStreamingMode",
  },
  {
    id: "suggest-next-prompt",
    section: "chat",
    storage: "device",
    targetId: "shared-setting-promptSuggestions",
  },
  {
    id: "generated-title-length",
    section: "chat",
    storage: "device",
    targetId: "shared-setting-threadTitleMaxWords",
  },
  {
    id: "provider-update-checks",
    section: "updates",
    storage: "device",
  },
  {
    id: "use-simulators",
    section: "device",
    storage: "device",
    part: "simulators",
  },
  {
    id: "agents-can-use-simulators",
    section: "device",
    storage: "device",
    part: "simulators",
  },
  {
    id: "device-hosts-over-ssh",
    section: "device",
    storage: "device",
    part: "simulators",
  },
  {
    id: "lower-agent-cpu-priority",
    section: "device",
    storage: "device",
    part: "power",
  },
  {
    id: "new-threads",
    section: "projects",
    storage: "device",
  },
  {
    id: "worktree-branch-prefix",
    section: "projects",
    storage: "device",
  },
  {
    id: "worktree-root",
    section: "projects",
    storage: "device",
  },
  {
    id: "worktree-submodules",
    section: "projects",
    storage: "device",
  },
  {
    id: "add-project-starts-in",
    section: "projects",
    storage: "device",
  },
  {
    id: "archive-confirmation",
    section: "inbox",
    storage: "app",
  },
  {
    id: "delete-confirmation",
    section: "inbox",
    storage: "app",
  },
  {
    id: "temporary-chats",
    section: "inbox",
    storage: "app",
    targetId: "settings-temporary-chats",
  },
  {
    id: "unpin-confirmation",
    section: "inbox",
    storage: "app",
  },
  {
    id: "thread-alerts",
    section: "notifications",
    storage: "app",
    targetId: "settings-thread-alerts",
  },
  {
    id: "in-app-alerts",
    section: "notifications",
    storage: "app",
    targetId: "settings-in-app-alerts",
  },
  {
    id: "update-track",
    section: "updates",
    storage: "app",
  },
  {
    id: "interface-font",
    section: "appearance",
    storage: "app",
    targetId: "settings-interface-font",
  },
  {
    id: "code-font",
    section: "appearance",
    storage: "app",
    targetId: "settings-code-font",
  },
  {
    id: "text-size",
    section: "appearance",
    storage: "app",
    targetId: "settings-text-size",
  },
  {
    id: "contrast",
    section: "appearance",
    storage: "app",
    targetId: "settings-contrast",
  },
  {
    id: "chat-background",
    section: "appearance",
    storage: "app",
    targetId: "settings-chat-background",
  },
  {
    id: "primary-color",
    section: "appearance",
    storage: "app",
    targetId: "settings-primary-color",
  },
  {
    id: "translucent-window",
    section: "appearance",
    storage: "app",
    desktopCapability: "windowTranslucencySupported",
  },
  {
    id: "app-icon",
    section: "appearance",
    storage: "app",
    desktopCapability: "appIcon",
  },
  {
    id: "theme-palette",
    section: "appearance",
    storage: "app",
    targetId: "settings-theme-palette",
  },
  {
    id: "send-shortcut",
    section: "keybindings",
    storage: "app",
  },
  {
    id: "messages-sent-while-a-turn-runs",
    section: "chat",
    storage: "app",
  },
  {
    id: "review-large-claude-resumes",
    section: "chat",
    storage: "app",
  },
  {
    id: "auto-collapse-wide-composer-labels",
    section: "chat",
    storage: "app",
  },
  {
    id: "always-use-build-mode",
    section: "chat",
    storage: "app",
  },
  {
    id: "chat-width",
    section: "appearance",
    storage: "app",
    targetId: "settings-chat-width",
  },
  {
    id: "float-devices-agents-open",
    section: "chat",
    storage: "app",
  },
  {
    id: "color-mode",
    section: "appearance",
    storage: "app",
    targetId: "settings-color-mode",
  },
  {
    id: "writing-style",
    section: "source-control",
    storage: "device",
  },
  {
    id: "commit-message-instructions",
    section: "source-control",
    storage: "device",
  },
  {
    id: "pull-request-instructions",
    section: "source-control",
    storage: "device",
  },
  {
    id: "pull-request-templates",
    section: "source-control",
    storage: "device",
  },
  {
    id: "provider-instances",
    section: "providers",
    storage: "device",
  },
  {
    id: "where-each-provider-runs",
    section: "providers",
    storage: "device",
  },
  {
    id: "private-agent-control",
    section: "agent-control",
    storage: "device",
    targetId: "Agent Control",
  },
  {
    id: "connected-apps",
    section: "apps",
    storage: "device",
  },
  {
    id: "mcp-servers",
    section: "plugins",
    storage: "device",
  },
  {
    id: "ryco-servers-and-skills",
    section: "plugins",
    storage: "device",
  },
  {
    id: "keyboard-shortcuts",
    section: "keybindings",
    storage: "app",
  },
  {
    id: "version-control",
    section: "source-control",
    storage: "device",
  },
  {
    id: "hosting-accounts",
    section: "source-control",
    storage: "device",
  },
  {
    id: "network-access",
    section: "device",
    storage: "this-computer",
    part: "access",
  },
  {
    id: "pairing-link",
    section: "device",
    storage: "this-computer",
    part: "access",
    // PAIRING_LINK_TARGET_ID: no heading reads "Pairing link", so it jumps to the Network access row.
    targetId: "pairing-link",
  },
  {
    id: "tailscale-https",
    section: "device",
    storage: "this-computer",
    part: "access",
  },
  {
    id: "keep-this-computer-awake",
    section: "device",
    storage: "this-computer",
    part: "power",
    desktopCapability: "setKeepAwakeMode",
    // DESKTOP_KEEP_AWAKE_ROW_ID: the row's title names the device, so it cannot be the target.
    targetId: "desktop-keep-awake",
  },
  {
    id: "open-at-login",
    section: "device",
    storage: "this-computer",
    part: "power",
    desktopCapability: "setLaunchAtLogin",
    // DESKTOP_LAUNCH_AT_LOGIN_ROW_ID
    targetId: "desktop-launch-at-login",
  },
  {
    id: "authorized-clients",
    section: "device",
    storage: "this-computer",
    part: "access",
  },
  {
    id: "update-everything",
    section: "updates",
    storage: "app",
  },
  // The section §13.5's copy points an owner at — "Settings → Security explains
  // what else this tab cannot check" — so the terms it sends them looking for
  // have to resolve here. `SettingsPage.test.ts` asserts they do.
  {
    id: "session-code",
    section: "device",
    storage: "device",
    part: "security",
    targetId: "node-security-session-code",
  },
  {
    id: "enrollment-fingerprint",
    section: "device",
    storage: "device",
    part: "security",
    targetId: "node-security-enrollment-fingerprint",
  },
  {
    id: "authorized-client-keys",
    section: "device",
    storage: "device",
    part: "security",
    targetId: "node-security-authorized-clients",
  },
  {
    id: "admission-policy",
    section: "device",
    storage: "device",
    part: "security",
    targetId: "node-security-admission-policy",
  },
  {
    id: "diagnostics",
    section: "diagnostics",
    storage: "device",
  },
  {
    id: "test-notification",
    section: "notifications",
    storage: "app",
  },
  {
    id: "statistics",
    section: "usage",
    storage: "device",
  },
  {
    id: "count-sessions-outside-ryco",
    section: "usage",
    storage: "device",
  },
  {
    id: "model-prices",
    section: "usage",
    storage: "device",
  },
  {
    id: "archive",
    section: "inbox",
    storage: "device-read",
  },
  {
    id: "import-conversations",
    section: "data",
    storage: "device",
  },
  {
    id: "chats-folder",
    section: "data",
    storage: "device",
  },
  {
    id: "storage",
    section: "data",
    storage: "device",
  },
  {
    id: "restore-this-device-s-defaults",
    section: "data",
    storage: "device",
  },
  {
    id: "settings-file",
    section: "data",
    storage: "app",
  },
  {
    id: "restore-this-app-s-defaults",
    section: "data",
    storage: "app",
  },
  {
    id: "usage-limits",
    section: "usage",
    storage: "device",
  },
  {
    id: "sharing-mode",
    section: "inbox",
    storage: "app",
  },
  {
    id: "usage-limit-warnings",
    section: "usage",
    storage: "app",
  },
  {
    id: "ryco-plugins",
    section: "plugins",
    storage: "device",
    targetId: "shared-setting-tokenSaving",
  },
  {
    id: "your-devices",
    section: "devices",
    storage: "app",
  },
  {
    id: "which-way-first",
    section: "devices",
    storage: "this-computer",
    desktopCapability: "getHubLaunchConfig",
  },
  {
    id: "add-a-device",
    section: "add-device",
    storage: "this-computer",
  },
  {
    id: "remote-environments",
    section: "add-device",
    storage: "this-computer",
  },
  {
    id: "ryco-account",
    section: "account",
    storage: "hub-app",
  },
  {
    id: "hub-address",
    section: "device",
    storage: "this-computer",
    part: "access",
    desktopCapability: "getHubLaunchConfig",
  },
  {
    id: "version",
    section: "about",
    storage: "app",
  },
  {
    id: "what-s-new",
    section: "about",
    storage: "app",
  },
  {
    id: "what-s-new-after-updates",
    section: "about",
    storage: "app",
  },
];

const ENGLISH = sourceTranslator(settingsSearchMessages);

/** The index in the language of `t`, matching English as well. */
export function buildSettingsSearchIndex(
  t: SettingsSearchTranslator,
): ReadonlyArray<SettingsSearchEntry> {
  return SETTINGS_SEARCH_SPECS.map(({ id, ...spec }) => {
    const shown = [t(`${id}.title`), t(`${id}.description`), t(`${id}.keywords`)] as const;
    const english =
      t === ENGLISH
        ? shown
        : ([
            ENGLISH(`${id}.title`),
            ENGLISH(`${id}.description`),
            ENGLISH(`${id}.keywords`),
          ] as const);
    return {
      ...spec,
      title: shown[0],
      description: shown[1],
      keywords: shown[2],
      matchText: bilingualMatchText(shown, english),
      sourceTitle: english[0],
    };
  });
}

/** The index in English, the source language. */
export const SETTINGS_SEARCH_INDEX: ReadonlyArray<SettingsSearchEntry> =
  buildSettingsSearchIndex(ENGLISH);

/**
 * What the settings page can show: this app, and the device it shows values
 * for. Built by {@link readSettingsSearchScope}.
 */
export interface SettingsSearchScope {
  readonly reach: SettingsReach;
  readonly localOnboarding: boolean;
  readonly hasDesktopCapability: (capability: SettingsDesktopCapability) => boolean;
}

/** Who may open which part of settings, for the device the page shows. */
export function readSettingsReach(
  node: Pick<EnvironmentSettingsTargetState, "target" | "isPrimary" | "nodeRole">,
): SettingsReach {
  const hosted = isHostedHubMode();
  return {
    hosted,
    desktopComputerUse: isElectron && Boolean(window.desktopBridge?.computerUse),
    desktopHub: isElectron && Boolean(window.desktopBridge?.getHubLaunchConfig),
    // A hosted role is already null while its snapshot is stale, and a device
    // that is not connected grants nothing until it is.
    device: node.target
      ? { gated: hosted || !node.isPrimary, role: node.target.connected ? node.nodeRole : null }
      : null,
  };
}

export function readSettingsSearchScope(
  node: Pick<EnvironmentSettingsTargetState, "target" | "isPrimary" | "nodeRole">,
): SettingsSearchScope {
  return {
    reach: readSettingsReach(node),
    localOnboarding: isLocalOnboardingClient(),
    hasDesktopCapability: (capability) => Boolean(window.desktopBridge?.[capability]),
  };
}

/**
 * Where a result lives, as the nav names it: "Work › Projects & worktrees", or
 * for a device page row "Devices › <device> › Security".
 */
export function describeSettingsSearchEntry(
  entry: Pick<SettingsSearchEntry, "section" | "part">,
  deviceLabel?: string | null,
  t?: Translator<typeof settingsMessages.source>,
): string {
  const section = settingsSection(entry.section);
  const group = t ? t(`group.${section.group}`) : SETTINGS_GROUP_TITLES[section.group];
  const sectionTitle = t ? t(`section.${entry.section}.title`) : section.title;
  if (entry.section !== "device") return `${group} › ${sectionTitle}`;
  const partTitle = entry.part
    ? t
      ? t(`devicePart.${entry.part}`)
      : SETTINGS_DEVICE_PART_TITLES[entry.part]
    : null;
  const part = partTitle ? ` › ${partTitle}` : "";
  return `${group}${deviceLabel ? ` › ${deviceLabel}` : ""}${part}`;
}

/**
 * Where picking a result opens: its section, on the device the search was
 * checked against, or this app's own device page for a row of this computer;
 * a device page row on its tab.
 */
export function settingsSearchEntryDestination(
  entry: Pick<SettingsSearchEntry, "section" | "storage" | "part">,
  devices: {
    readonly target: EnvironmentId | null;
    readonly primary: EnvironmentId | null;
  },
): {
  readonly section: SettingsPageSectionId;
  readonly environmentId: EnvironmentId | null;
  readonly deviceTab: SettingsDevicePartId | null;
} {
  const ownDevice = entry.storage === "this-computer" || entry.storage === "desktop";
  return {
    section: entry.section,
    environmentId: ownDevice ? (devices.primary ?? devices.target) : devices.target,
    deviceTab: entry.section === "device" ? (entry.part ?? null) : null,
  };
}

/** The entries a settings search lists for `query`, in index order. */
export function filterSettingsSearchEntries(
  query: string,
  scope: SettingsSearchScope,
  entries: ReadonlyArray<SettingsSearchEntry> = SETTINGS_SEARCH_INDEX,
): SettingsSearchEntry[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) return [];
  return entries.filter(
    (entry) =>
      settingsSectionShown(entry.section, scope.reach) &&
      settingsStorageReachable(entry.storage, scope.reach) &&
      (!entry.localOnboardingOnly || scope.localOnboarding) &&
      (!entry.desktopCapability || scope.hasDesktopCapability(entry.desktopCapability)) &&
      (entry.matchText ?? `${entry.title} ${entry.description} ${entry.keywords ?? ""}`)
        .toLowerCase()
        .includes(normalizedQuery),
  );
}
