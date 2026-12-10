import { describe, expect, it } from "vitest";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";
import { settingsRestorePlan } from "./settingsRestore";

const changed = {
  ...DEFAULT_UNIFIED_SETTINGS,
  timestampFormat: "12-hour" as const,
  enableProviderUpdateChecks: false,
  addProjectBaseDirectory: "/remote/projects",
};
describe("settings reset ownership", () => {
  it("resets local preferences without changing any node settings", () => {
    const plan = settingsRestorePlan(changed, "dark", "client");
    expect(plan).toEqual({
      keys: ["theme", "timestampFormat"],
      resetTheme: true,
      patch: { timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat },
    });
  });
  it("resets the node without changing the current client's theme or preferences", () => {
    const plan = settingsRestorePlan(changed, "dark", "node");
    expect(plan).toEqual({
      keys: ["enableProviderUpdateChecks", "addProjectBaseDirectory"],
      resetTheme: false,
      patch: { enableProviderUpdateChecks: true, addProjectBaseDirectory: "" },
    });
  });
  it("restores the follow-up behaviour as a local preference", () => {
    const plan = settingsRestorePlan(
      { ...DEFAULT_UNIFIED_SETTINGS, followUpBehavior: "steer" },
      "system",
      "client",
    );
    expect(plan).toEqual({
      keys: ["followUpBehavior"],
      resetTheme: false,
      patch: { followUpBehavior: "queue" },
    });
    expect(
      settingsRestorePlan(
        { ...DEFAULT_UNIFIED_SETTINGS, followUpBehavior: "steer" },
        "system",
        "node",
      ).patch,
    ).toEqual({});
  });
  it("restores the send shortcut and chat width as local preferences", () => {
    const settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      sendShortcut: "mod-enter" as const,
      chatWidth: "wide" as const,
    };
    expect(settingsRestorePlan(settings, "system", "client")).toEqual({
      keys: ["sendShortcut", "chatWidth"],
      resetTheme: false,
      patch: { sendShortcut: "enter", chatWidth: "comfortable" },
    });
    expect(settingsRestorePlan(settings, "system", "node").patch).toEqual({});
  });
  it("turns the Claude resume review back on as a local preference", () => {
    const settings = { ...DEFAULT_UNIFIED_SETTINGS, claudeResumeReview: false };
    expect(settingsRestorePlan(settings, "system", "client")).toEqual({
      keys: ["claudeResumeReview"],
      resetTheme: false,
      patch: { claudeResumeReview: true },
    });
    expect(settingsRestorePlan(settings, "system", "node").patch).toEqual({});
  });
  it("restores the thread alert switches as local preferences", () => {
    const settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      notifyOnTurnCompleteWhenUnfocused: false,
      threadNotificationSound: true,
      threadNotificationToasts: false,
    };
    expect(settingsRestorePlan(settings, "system", "client")).toEqual({
      keys: [
        "notifyOnTurnCompleteWhenUnfocused",
        "threadNotificationSound",
        "threadNotificationToasts",
      ],
      resetTheme: false,
      patch: {
        notifyOnTurnCompleteWhenUnfocused: true,
        threadNotificationSound: false,
        threadNotificationToasts: true,
      },
    });
    expect(settingsRestorePlan(settings, "system", "node").patch).toEqual({});
  });
  it("restores the writing style as a node setting and keeps project overrides", () => {
    const settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      gitWritingStyle: "conventional" as const,
      projectGitWritingStyle: { p1: "default" as const },
    };
    expect(settingsRestorePlan(settings, "system", "node")).toEqual({
      keys: ["gitWritingStyle"],
      resetTheme: false,
      patch: { gitWritingStyle: "repository" },
    });
    expect(settingsRestorePlan(settings, "system", "client").patch).toEqual({});
  });
  it("turns pull request templates back on as a node setting", () => {
    const settings = { ...DEFAULT_UNIFIED_SETTINGS, pullRequestTemplates: false };
    expect(settingsRestorePlan(settings, "system", "node")).toEqual({
      keys: ["pullRequestTemplates"],
      resetTheme: false,
      patch: { pullRequestTemplates: true },
    });
    expect(settingsRestorePlan(settings, "system", "client").patch).toEqual({});
  });
  it("does not write defaults for unchanged settings", () => {
    expect(settingsRestorePlan(DEFAULT_UNIFIED_SETTINGS, "system", "node").patch).toEqual({});
  });
  it("restores the usage-limit recovery settings to off on the node", () => {
    const plan = settingsRestorePlan(
      { ...DEFAULT_UNIFIED_SETTINGS, autoResumeLimitedThreads: true, snoozeLimitedThreads: true },
      "system",
      "node",
    );
    expect(plan).toEqual({
      keys: ["autoResumeLimitedThreads", "snoozeLimitedThreads"],
      resetTheme: false,
      patch: { autoResumeLimitedThreads: false, snoozeLimitedThreads: false },
    });
  });
  it("restores the lowered agent CPU priority to on, on the node only", () => {
    const settings = { ...DEFAULT_UNIFIED_SETTINGS, lowerAgentProcessPriority: false };
    expect(settingsRestorePlan(settings, "system", "node")).toEqual({
      keys: ["lowerAgentProcessPriority"],
      resetTheme: false,
      patch: { lowerAgentProcessPriority: true },
    });
    expect(settingsRestorePlan(settings, "system", "client").patch).toEqual({});
  });
  it("restores continue-after-restart to off on the node only", () => {
    const settings = { ...DEFAULT_UNIFIED_SETTINGS, continueThreadsAfterRestart: true };
    expect(settingsRestorePlan(settings, "system", "node")).toEqual({
      keys: ["continueThreadsAfterRestart"],
      resetTheme: false,
      patch: { continueThreadsAfterRestart: false },
    });
    expect(settingsRestorePlan(settings, "system", "client").patch).toEqual({});
  });
  it("restores where pull request links open as a local preference", () => {
    const settings = { ...DEFAULT_UNIFIED_SETTINGS, changeRequestLinkTarget: "browser" as const };
    expect(settingsRestorePlan(settings, "system", "client")).toEqual({
      keys: ["changeRequestLinkTarget"],
      resetTheme: false,
      patch: { changeRequestLinkTarget: "ryco" },
    });
    expect(settingsRestorePlan(settings, "system", "node").patch).toEqual({});
  });
});
