import { EnvironmentId } from "@ryco/contracts";
import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { settingsMessages } from "@ryco/client-runtime/i18n/messages/settings";
import { settingsKeyboardMessages } from "@ryco/client-runtime/i18n/messages/settingsKeyboard";
import { settingsSearchMessages } from "@ryco/client-runtime/i18n/messages/settingsSearch";
import { describe, expect, it } from "vite-plus/test";

import { buildKeybindingSearchEntries } from "./keybindingSearchEntries";

import type { HostedSettingsRole, SettingsReach } from "./settingsSections.logic";
import {
  buildSettingsSearchIndex,
  describeSettingsSearchEntry,
  filterSettingsSearchEntries,
  settingsSearchEntryDestination,
  SETTINGS_SEARCH_INDEX,
  type SettingsDesktopCapability,
  type SettingsSearchScope,
} from "./settingsSearchIndex";

/** A local browser on its own primary device, unless overridden. */
function scope(
  overrides: {
    readonly hosted?: boolean;
    readonly desktopComputerUse?: boolean;
    readonly desktopHub?: boolean;
    readonly device?: SettingsReach["device"];
    readonly localOnboarding?: boolean;
    readonly capabilities?: ReadonlyArray<SettingsDesktopCapability>;
  } = {},
): SettingsSearchScope {
  const { capabilities = [] } = overrides;
  return {
    reach: {
      hosted: overrides.hosted ?? false,
      desktopComputerUse: overrides.desktopComputerUse ?? false,
      desktopHub: overrides.desktopHub ?? false,
      device: overrides.device === undefined ? { gated: false, role: "owner" } : overrides.device,
    },
    localOnboarding: overrides.localOnboarding ?? false,
    hasDesktopCapability: (capability) => capabilities.includes(capability),
  };
}

/** A device whose role decides: hosted, or a device other than this app's own. */
const gated = (role: HostedSettingsRole): SettingsReach["device"] => ({ gated: true, role });

const titles = (query: string, searchScope: SettingsSearchScope) =>
  filterSettingsSearchEntries(query, searchScope).map((entry) => entry.title);

describe("filterSettingsSearchEntries", () => {
  it("matches title, description and keywords in index order, only while typing", () => {
    expect(titles("diff", scope())).toEqual([
      "Diff style",
      "Diff line wrapping",
      "Hide whitespace changes",
      "Code font",
    ]);
    expect(titles("  DEVICE name ", scope())).toEqual(["Device name"]);
    expect(titles("", scope())).toEqual([]);
    expect(titles("   ", scope())).toEqual([]);
  });

  it("lists desktop rows only where the desktop offers them", () => {
    expect(titles("quit", scope())).toEqual([]);
    expect(titles("quit", scope({ capabilities: ["quitShortcut"] }))).toEqual(["Quit shortcut"]);
    expect(titles("browser use", scope({ capabilities: ["computerUse"] }))).toEqual([]);
    expect(
      titles("browser use", scope({ capabilities: ["computerUse"], desktopComputerUse: true })),
    ).toEqual(["Browser Use"]);
  });

  it("lists the welcome tour only on a local onboarding client", () => {
    expect(titles("tour", scope())).toEqual([]);
    expect(titles("tour", scope({ localOnboarding: true }))).toEqual(["Welcome tour"]);
  });

  it("gives a hosted viewer this app's rows and the device's archive, never its settings", () => {
    const viewer = scope({ hosted: true, device: gated("viewer") });
    const results = filterSettingsSearchEntries("thread", viewer);
    expect(results.length).toBeGreaterThan(0);
    expect(
      results.every((entry) => entry.storage === "app" || entry.storage === "device-read"),
    ).toBe(true);
    expect(titles("unarchive", viewer)).toEqual(["Archive"]);
    expect(titles("device name", viewer)).toEqual([]);
    expect(titles("device name", scope({ hosted: true, device: gated("owner") }))).toEqual([
      "Device name",
    ]);
  });

  it("keeps this computer's reach and pairing off the hosted client", () => {
    expect(titles("pairing link", scope())).toEqual([
      "Pairing link",
      "Another Ryco by its address",
    ]);
    expect(titles("pairing link", scope({ hosted: true, device: gated("owner") }))).toEqual([]);
  });

  it("fails closed for device rows while the role is unknown or stale", () => {
    const local = filterSettingsSearchEntries("device", scope());
    expect(local.some((entry) => entry.storage === "device")).toBe(true);
    for (const withoutDevice of [scope({ device: null }), scope({ device: gated(null) })]) {
      expect(
        filterSettingsSearchEntries("device", withoutDevice).filter(
          (entry) => entry.storage === "device" || entry.storage === "device-read",
        ),
      ).toEqual([]);
    }
    expect(titles("device name", scope({ device: gated("owner") }))).toEqual(["Device name"]);
  });
});

describe("where a result opens", () => {
  const target = EnvironmentId.make("remote");
  const primary = EnvironmentId.make("local");

  it("opens device rows on the device searched, this computer's rows on its own page, on their tab", () => {
    const entry = (title: string) => SETTINGS_SEARCH_INDEX.find((item) => item.title === title)!;
    expect(settingsSearchEntryDestination(entry("Worktree root"), { target, primary })).toEqual({
      section: "projects",
      environmentId: target,
      deviceTab: null,
    });
    expect(settingsSearchEntryDestination(entry("Network access"), { target, primary })).toEqual({
      section: "device",
      environmentId: primary,
      deviceTab: "access",
    });
    expect(settingsSearchEntryDestination(entry("Session code"), { target, primary })).toEqual({
      section: "device",
      environmentId: target,
      deviceTab: "security",
    });
  });

  it("names the place as the nav does", () => {
    expect(describeSettingsSearchEntry({ section: "projects" })).toBe(
      "Work › Projects & worktrees",
    );
    expect(describeSettingsSearchEntry({ section: "device", part: "security" }, "Studio Mac")).toBe(
      "Devices › Studio Mac › Security",
    );
  });
});

describe("settings search in another language", () => {
  async function german() {
    await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
    const snapshot = i18n.getSnapshot();
    return {
      search: i18n.translator(snapshot, settingsSearchMessages),
      keyboard: i18n.translator(snapshot, settingsKeyboardMessages),
      settings: i18n.translator(snapshot, settingsMessages),
    };
  }

  it("shows the rows in that language and finds them by its words or by English", async () => {
    const t = await german();
    const index = buildSettingsSearchIndex(t.search);
    const found = (query: string) =>
      filterSettingsSearchEntries(query, scope(), index).map((entry) => entry.title);
    expect(found("Projekt-Standards")).toContain("Projekt-Standards");
    expect(found("project defaults")).toContain("Projekt-Standards");
    expect(index).toHaveLength(SETTINGS_SEARCH_INDEX.length);
  });

  it("names a result's place and a shortcut in that language", async () => {
    const t = await german();
    const entry = buildSettingsSearchIndex(t.search).find((item) => item.section === "projects")!;
    expect(describeSettingsSearchEntry(entry, null, t.settings)).toBe(
      `${t.settings("group.work")} › ${t.settings("section.projects.title")}`,
    );
    const shortcuts = buildKeybindingSearchEntries(t.keyboard);
    const jump = shortcuts.find((item) => item.targetId === "keybinding-thread.jump.1")!;
    expect(jump.title).toBe(t.keyboard("command.jumpToThreads"));
    expect(jump.matchText).toContain("Jump to thread 1–9");
  });
});
