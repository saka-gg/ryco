import { type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const preferences = vi.hoisted(() => ({
  value: {} as { claudeResumeReview?: boolean; usageLimitWarnings?: boolean },
  hydrated: true,
  update: vi.fn(),
}));
// No React renderer here: the translator is read straight from the shared runtime (English).
vi.mock("../../i18n", async () => {
  const { i18n } = await import("@ryco/client-runtime/i18n");
  return {
    useTranslation: (namespace: Parameters<typeof i18n.translator>[1]) =>
      i18n.translator(i18n.getSnapshot(), namespace),
  };
});
vi.mock("react-native", () => ({ ScrollView: "ScrollView" }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../../state/preferencesStore", () => ({
  isClaudeResumeReviewEnabled: (value: { claudeResumeReview?: boolean }) =>
    value.claudeResumeReview !== false,
  isUsageLimitWarningsEnabled: (value: { usageLimitWarnings?: boolean }) =>
    value.usageLimitWarnings !== false,
  updatePreferences: preferences.update,
  useIsPreferencesHydrated: () => preferences.hydrated,
  usePreferences: () => preferences.value,
}));
vi.mock("./components/SettingsRow", () => ({ SettingsRow: "SettingsRow" }));
vi.mock("./components/SettingsSwitchRow", () => ({ SettingsSwitchRow: "SettingsSwitchRow" }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: "SettingsSection" }));
vi.mock("./NodeStorageSettings", () => ({ NodeStorageSettings: "NodeStorageSettings" }));
vi.mock("./SharingModeSettings", () => ({ SharingModeSettings: "SharingModeSettings" }));
vi.mock("./NodeNewTaskDefaults", () => ({ NodeNewTaskDefaults: "NodeNewTaskDefaults" }));
vi.mock("./updates/NodeUpdatesSettings", () => ({ NodeUpdatesSettings: "NodeUpdatesSettings" }));
import { SettingsWorkspaceRouteScreen } from "./SettingsWorkspaceRouteScreen";

function findRow(node: unknown, label: string): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map((child) => findRow(child, label)).find(Boolean);
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  const props = (node as ReactElement<Record<string, unknown>>).props;
  return props.label === label ? props : findRow(props.children, label);
}

function hasElement(node: unknown, type: string): boolean {
  if (Array.isArray(node)) return node.some((child) => hasElement(child, type));
  if (!node || typeof node !== "object" || !("props" in node)) return false;
  const element = node as ReactElement<Record<string, unknown>>;
  return element.type === type || hasElement(element.props.children, type);
}

describe("new-task defaults", () => {
  it("are each node's own editable panel, not fixed labels", () => {
    const screen = SettingsWorkspaceRouteScreen();
    expect(hasElement(screen, "NodeNewTaskDefaults")).toBe(true);
    expect(findRow(screen, "Provider and model")).toBeUndefined();
    // Runtime mode is execution authority, chosen per task: never a default here.
    expect(findRow(screen, "Runtime mode")).toBeUndefined();
  });
});

describe("the Claude resume review switch", () => {
  const findReviewRow = () =>
    findRow(SettingsWorkspaceRouteScreen(), "Review large Claude resumes");

  it("is on until this device turns it off, and writes the device preference", () => {
    preferences.hydrated = true;
    preferences.value = {};
    expect(findReviewRow()).toMatchObject({ value: true });
    preferences.value = { claudeResumeReview: false };
    const row = findReviewRow();
    expect(row).toMatchObject({ value: false });
    (row?.onValueChange as (value: boolean) => void)(true);
    expect(preferences.update).toHaveBeenCalledWith({ claudeResumeReview: true });
  });

  it("waits for the saved preferences before offering the switch", () => {
    preferences.hydrated = false;
    expect(findReviewRow()).toBeUndefined();
    preferences.hydrated = true;
  });
});

describe("the usage-limit warnings switch", () => {
  const findWarningsRow = () => findRow(SettingsWorkspaceRouteScreen(), "Usage-limit warnings");

  it("is on until this device turns it off, and writes the device preference", () => {
    preferences.hydrated = true;
    preferences.value = {};
    expect(findWarningsRow()).toMatchObject({ value: true });
    preferences.value = { usageLimitWarnings: false };
    const row = findWarningsRow();
    expect(row).toMatchObject({ value: false });
    (row?.onValueChange as (value: boolean) => void)(true);
    expect(preferences.update).toHaveBeenCalledWith({ usageLimitWarnings: true });
  });

  it("waits for the saved preferences before offering the switch", () => {
    preferences.hydrated = false;
    expect(findWarningsRow()).toBeUndefined();
    preferences.hydrated = true;
  });
});
