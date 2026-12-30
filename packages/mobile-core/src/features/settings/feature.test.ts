import { settingsSharingStorageKeys } from "@ryco/client-runtime/state/settings/settingsSharingClock";
import { ProviderInstanceId } from "@ryco/contracts/provider-instance";
import type { ProviderSignInState, ServerConfig, ServerProvider } from "@ryco/contracts";
import { SETTINGS_SHARING_VERSION } from "@ryco/shared/settingsSharing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { minutesAgo, NOW, project, thread } from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import {
  LAPTOP,
  pageOf,
  startSettingsHost,
  STUDIO,
  type SettingsHost,
} from "../../../test/support/settingsHost.ts";
import type { chatsContract } from "../chats/contract.ts";
import { testNodeConfig } from "./model/newTaskDefaults.testSupport.ts";

type ChatsList = (typeof chatsContract)["topics"]["list"];

let host: SettingsHost;
const start = async (options?: Parameters<typeof startSettingsHost>[0]) => {
  host?.dispose();
  host = await startSettingsHost(options);
};
/** A machine that supports everything the settings ask of one. */
const current =
  (edit: (config: ServerConfig) => ServerConfig = (config) => config) =>
  (config: ServerConfig) =>
    edit({
      ...config,
      environment: {
        ...config.environment,
        capabilities: {
          ...config.environment.capabilities,
          projectPreferences: true,
          worktreeSubmoduleSettings: true,
          storageManagement: true,
          nodeAutoSettlement: true,
        },
      },
      providers: testNodeConfig().providers,
    });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await start();
});
afterEach(() => {
  host.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the list", () => {
  it("shows every row of the Expo app, in its order and groups, and the automations", () => {
    host.addMachine(STUDIO, "Studio");
    host.addMachine(LAPTOP, "Laptop");
    host.setConnected(LAPTOP, false);
    const root = host.openPage(pageOf("root"));
    expect(root.read().lists.sections.map(({ rows }) => rows.map(({ id }) => id))).toEqual([
      ["account", "machines", "updates"],
      ["appearance", "notifications", "inbox"],
      ["automations", "provider-accounts", "workspace"],
      ["archived", "storage", "diagnostics", "about"],
    ]);
    expect(root.row("account")).toMatchObject({ label: "No Hub" });
    expect(root.row("machines").value).toBe("1 of 2 online");
    expect(root.row("about").value).toBe("1.0.0");
    expect(root.row("workspace").control).toEqual({
      kind: "open",
      target: { kind: "route", route: "workspace" },
    });
  });
});

describe("the chosen language", () => {
  const PAGES = (
    ["root", "appearance", "notifications", "inbox", "storage", "about", "diagnostics"] as const
  ).map((page) => pageOf(page));
  /** Every text of the pages that a person reads, without names and numbers. */
  const wordsOf = () =>
    PAGES.flatMap((page) => {
      const { state, lists } = host.openPage(page).read();
      return [
        state.title,
        state.intro,
        state.footer,
        state.cancelLabel,
        state.changeFailed,
        ...lists.sections.flatMap(({ title, footer, rows }) => [
          title,
          footer,
          ...rows.flatMap(({ label, detail, value, confirm }) => [
            label,
            detail,
            value,
            confirm?.title,
            confirm?.message,
            confirm?.confirmLabel,
          ]),
        ]),
      ];
    }).filter((text): text is string => !!text && /[a-z]{2}/i.test(text));

  it("is the only one on a page", async () => {
    host.addMachine(STUDIO, "Studio", "owner", current());
    const english = new Set(wordsOf());
    await host.run("reportDevice", { languages: ["de-DE"], isScreenCaptured: false });
    const root = host.openPage(pageOf("root"));
    await host.until(() => expect(root.read().state.title).toBe("Einstellungen"));
    const unchanged = new Set(wordsOf().filter((text) => english.has(text)));
    // Names, and words that German has too.
    const same = ["1 online", "Agents", "Build", "Chats", "Code", "Deutsch", "English"];
    expect([...unchanged].toSorted()).toEqual([...same, "Ryco", "System", "Text", "Version"]);
  });
});

describe("appearance", () => {
  const APPEARANCE = pageOf("appearance");

  it("changes the theme, keeps it and says so to the whole app", async () => {
    const page = host.openPage(APPEARANCE);
    const look = host.open("look", {});
    expect(look.read().state).toMatchObject({ isKnown: true, theme: "system", language: "en" });
    expect(page.row("theme.system").value).toBe("Selected");
    expect(await host.tap(APPEARANCE, "theme.dark")).toEqual({ value: { isDone: false } });
    await host.until(() => expect(look.read().state.theme).toBe("dark"));
    expect(page.row("theme.dark").control).toEqual({ kind: "choice", isSelected: true });

    const { storage } = host;
    await eventually(() => expect([...storage.values()].join()).toContain('"theme":"dark"'));
    await start({ storage });
    const again = host.open("look", {});
    await host.until(() => expect(again.read().state.theme).toBe("dark"));
  });

  it("follows the device's language until the person picks one", async () => {
    const page = host.openPage(APPEARANCE);
    await host.run("reportDevice", { languages: ["de-AT"], isScreenCaptured: false });
    await host.until(() => expect(page.read().state.title).toBe("Darstellung"));
    expect(page.row("language.system").label).toContain("Deutsch");
    await host.tap(APPEARANCE, "language.en");
    await host.until(() => expect(page.read().state.title).toBe("Appearance"));
    expect(page.row("language.system").label).toContain("Deutsch");
  });

  it("steps the text sizes within their limits", async () => {
    const page = host.openPage(APPEARANCE);
    const look = host.open("look", {});
    const before = look.read().state.baseFontSize;
    await host.change(APPEARANCE, "base-font", { kind: "step", direction: "increase" });
    await host.until(() => expect(look.read().state.baseFontSize).toBeGreaterThan(before));
    for (let step = 0; step < 30; step += 1) {
      await host.change(APPEARANCE, "code-font", { kind: "step", direction: "decrease" });
    }
    expect(page.row("code-font").control).toMatchObject({ canDecrease: false, canIncrease: true });
  });

  it("offers every app icon", () => {
    const { control } = host.openPage(APPEARANCE).row("app-icon");
    expect(control.kind === "app-icons" && control.icons.map((icon) => icon.iconName)).toEqual([
      null,
      "AppIcon-light",
      "AppIcon-dark",
      "AppIcon-ignition",
    ]);
  });

  it("picks one of the device's voices, which closes the sheet", async () => {
    const voices = pageOf("voices");
    const page = host.openPage(APPEARANCE);
    const sheet = host.openPage(voices);
    await host.run("reportVoices", {
      voices: [
        { id: "anna", name: "Anna", language: "German", quality: "enhanced" },
        { id: "sam", name: "Samantha", language: "English", quality: "default" },
      ],
    });
    await host.until(() => expect(sheet.ids()).toEqual(["system", "voice.anna", "voice.sam"]));
    expect(sheet.row("voice.anna").detail).toBe("Enhanced");
    expect(await host.tap(voices, "voice.anna")).toEqual({ value: { isDone: true } });
    await host.until(() => expect(page.row("voice").value).toBe("Anna"));
    await host.change(APPEARANCE, "rate", { kind: "choose", choice: "1.5" });
    await host.until(() => expect(page.row("rate").value).toBe("1.5×"));
  });

  it("refuses a change the row does not offer, or that nobody shows", async () => {
    const page = host.openPage(APPEARANCE);
    const refused = { error: { code: "not-offered" } };
    expect(await host.tap(APPEARANCE, "gone")).toMatchObject(refused);
    expect(await host.tap(APPEARANCE, "wrap-code")).toMatchObject(refused);
    expect(await host.change(APPEARANCE, "rate", { kind: "choose", choice: "9000" })).toMatchObject(
      refused,
    );
    page.close();
    expect(await host.tap(APPEARANCE, "theme.dark")).toMatchObject(refused);
  });
});

describe("chats", () => {
  const INBOX = pageOf("inbox");

  it("changes this phone's own rule while no machine keeps one", async () => {
    const page = host.openPage(INBOX);
    expect(page.ids()).not.toContain("apply-all");
    await host.tap(INBOX, "days.7");
    await host.until(() => expect(page.row("days.7").value).toBe("Selected"));
    expect(host.preferences.getPreferencesSnapshot().sidebarAutoSettleAfterDays).toBe(7);
    await host.tap(INBOX, "days.never");
    await host.until(() => expect(page.row("days.never").value).toBe("Selected"));
  });

  it("changes the rule of the machine picked above", async () => {
    host.addMachine(STUDIO, "Studio", "owner", current());
    host.addMachine(LAPTOP, "Laptop", "client", current());
    const page = host.openPage(INBOX);
    expect(page.section("machines")?.rows.map(({ label }) => label)).toEqual(["Laptop", "Studio"]);
    await host.tap(INBOX, `machine.${LAPTOP}`);
    // A viewer reads the rule and does not change it.
    await host.until(() => expect(page.row("days.7").isEnabled).toBe(false));
    await host.tap(INBOX, `machine.${STUDIO}`);
    await host.until(() => expect(page.row("days.7").isEnabled).toBe(true));
    host.updateSettings.mockClear();
    await host.tap(INBOX, "days.7");
    expect(host.updateSettings.mock.calls[0]?.[0]).toMatchObject({ threadAutoSettleAfterDays: 7 });
    await host.until(() => expect(page.row("days.7").value).toBe("Selected"));
  });

  it("says which machine refused", async () => {
    host.addMachine(STUDIO, "Studio", "owner", current());
    const page = host.openPage(INBOX);
    await settle();
    host.updateSettings.mockRejectedValue(new Error("The disk is full."));
    await host.tap(INBOX, "days.7");
    await host.until(() => expect(page.row("apply-all").detail).toBe("Studio: The disk is full."));
  });

  it("hands this phone's rule to a machine that has none, once", async () => {
    host.preferences.updatePreferences({ sidebarAutoSettleAfterDays: 14 });
    host.addMachine(STUDIO, "Studio", "owner", current());
    await eventually(() =>
      expect(host.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ threadAutoSettleAfterDays: 14 }),
      ),
    );
    const handed = host.updateSettings.mock.calls.length;
    host.setConnected(STUDIO, true);
    await settle();
    expect(host.updateSettings).toHaveBeenCalledTimes(handed);
  });
});

describe("storage", () => {
  const STORAGE = pageOf("storage");

  it("switches the grouping of the Chats tab", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/x/ryco",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:x/r.git" },
      name: "ryco",
    };
    for (const environmentId of [STUDIO, LAPTOP]) {
      host.addMachine(environmentId, environmentId);
      host.sync([thread(`on-${environmentId}`)], {
        environmentId,
        projects: [project("ryco", "ryco", { repositoryIdentity })],
      });
    }
    await host.runCommand("chats.selectFilter", { filter: "by-project" });
    const chats = host.openTopic<ChatsList>("chats.list", {});
    const page = host.openPage(STORAGE);
    expect(page.row("group-projects").control).toEqual({ kind: "switch", isOn: true });
    const projects = () => chats.read().lists.rows.filter((row) => row.content.kind === "section");
    await host.until(() => expect(projects()).toHaveLength(1));
    await host.change(STORAGE, "group-projects", { kind: "switch", isOn: false });
    await host.until(() => expect(projects()).toHaveLength(2));
    expect(page.row("group-projects").control).toEqual({ kind: "switch", isOn: false });
    chats.close();
  });

  it("stops remembering conversations", async () => {
    host.openPage(STORAGE);
    await host.change(STORAGE, "keep-conversations", { kind: "switch", isOn: false });
    expect(host.preferences.isThreadContentCacheEnabled()).toBe(false);
  });

  it("asks before it clears a machine's copy, and clears only that", async () => {
    host.addMachine(STUDIO, "Studio");
    host.addMachine(LAPTOP, "Laptop");
    const saved = [
      { environmentId: STUDIO, bytes: 2048, threadCount: 3, projectCount: 1 },
      { environmentId: LAPTOP, bytes: 1024, threadCount: 1, projectCount: 1 },
    ];
    vi.spyOn(host.core.savedContent, "usage").mockImplementation(async () =>
      saved.map((stat) => ({
        environmentId: stat.environmentId,
        label: stat.environmentId === STUDIO ? "Studio" : "Laptop",
        snapshotBytes: stat.bytes,
        imageBytes: 0,
        threads: stat.threadCount,
        projects: stat.projectCount,
        pullRequests: stat.environmentId === STUDIO ? 2 : 0,
        totalBytes: stat.bytes,
      })),
    );
    const clear = vi
      .spyOn(host.core.savedContent, "clearEnvironment")
      .mockImplementation(async () => {
        saved.shift();
      });
    const page = host.openPage(STORAGE);
    await host.until(() => expect(page.row(`${STUDIO}.clear`).value).toBe("2.0 KB"));
    expect(page.row("cache-total").value).toBe("3.0 KB");
    expect(page.row(`${STUDIO}.pullRequests`).value).toBe("2");
    expect(page.ids()).not.toContain(`${LAPTOP}.pullRequests`);
    expect(page.row(`${STUDIO}.clear`)).toMatchObject({
      isDestructive: true,
      confirm: { title: "Clear cache for Studio?", confirmLabel: "Clear cache" },
    });
    await host.tap(STORAGE, `${STUDIO}.clear`);
    expect(clear.mock.calls).toEqual([[STUDIO]]);
    await host.until(() =>
      expect(page.row("cache-cleared").label).toBe("Cache cleared for Studio."),
    );
    expect(page.ids()).toContain(`${LAPTOP}.clear`);
  });

  it("says when it could not clear", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    host.addMachine(STUDIO, "Studio");
    vi.spyOn(host.core.savedContent, "usage").mockResolvedValue([
      {
        environmentId: STUDIO,
        label: "Studio",
        snapshotBytes: 10,
        imageBytes: 0,
        threads: 1,
        projects: 1,
        pullRequests: 0,
        totalBytes: 10,
      },
    ]);
    vi.spyOn(host.core.savedContent, "clearEnvironment").mockRejectedValue(new Error("busy"));
    const page = host.openPage(STORAGE);
    await host.until(() => page.row(`${STUDIO}.clear`));
    await host.tap(STORAGE, `${STUDIO}.clear`);
    await host.until(() =>
      expect(page.row("cache-error").label).toBe("Could not clear this cache. Please try again."),
    );
    expect(page.row(`${STUDIO}.clear`).isEnabled).toBe(true);
  });
});

describe("about and diagnostics", () => {
  const DIAGNOSTICS = pageOf("diagnostics");

  it("names the version and the build", () => {
    const page = host.openPage(pageOf("about"));
    expect(page.row("version").value).toBe("1.0.0");
    expect(page.row("build").value).toBe("Production");
    expect(page.row("licenses").control).toMatchObject({ target: { route: "licenses" } });
  });

  it("lists crashes without what they quote, and clears them", async () => {
    const page = host.openPage(DIAGNOSTICS);
    await host.until(() => page.row("none"));
    await host.run("recordCrash", {
      at: minutesAgo(1),
      message:
        'Unexpected token in "my secret chat" from https://hub.example/?ticket=abc for me@example.com, key sk1234567890abcdefghijkl, number 12345 67890 12345',
      stack: "at send (/Users/someone/app/main.js:1:2)",
    });
    await host.until(() => expect(page.section("crashes")?.rows).toHaveLength(1));
    const { control } = page.row("copy");
    const shown = JSON.stringify(page.read());
    expect(control.kind === "copy" && control.text).toContain("1.0.0");
    expect(control.kind === "copy" && control.text).toContain("Build: 42");
    for (const secret of [
      "secret chat",
      "ticket",
      "me@example",
      "sk1234567890",
      "67890",
      "someone",
    ]) {
      expect(shown).not.toContain(secret);
      expect(host.crashLog.text).not.toContain(secret);
    }
    await host.tap(DIAGNOSTICS, "clear");
    await host.until(() => page.row("none"));
    expect(host.crashLog.text).toBeNull();
    expect(page.row("clear").isEnabled).toBe(false);
  });

  it("says when the crash log could not be read, and clears a damaged one", async () => {
    host.crashLog.text = "[{";
    const page = host.openPage(DIAGNOSTICS);
    await host.until(() => page.row("unreadable"));
    const { control } = page.row("copy");
    expect(control.kind === "copy" && control.text).toContain("could not be read");
    await host.tap(DIAGNOSTICS, "clear");
    await host.until(() => page.row("none"));
    expect(host.crashLog.text).toBeNull();
  });

  it("keeps two crashes recorded at once", async () => {
    const crash = (message: string) => ({ at: minutesAgo(1), message, stack: null });
    await Promise.all([
      host.run("recordCrash", crash("first")),
      host.run("recordCrash", crash("second")),
    ]);
    const page = host.openPage(DIAGNOSTICS);
    await host.until(() => expect(page.section("crashes")?.rows).toHaveLength(2));
  });
});

describe("new task defaults", () => {
  const WORKSPACE = pageOf("workspace");
  const row = (key: string, scope = "node") => `${STUDIO}.${scope}.${key}`;

  it("shows a machine's defaults and saves a change on it", async () => {
    host.addMachine(STUDIO, "Studio", "owner", current());
    host.sync([thread("a")]);
    const page = host.openPage(WORKSPACE);
    await host.until(() => expect(page.row(row("defaultThreadEnvMode")).isEnabled).toBe(true));
    const { control } = page.row(row("defaultThreadEnvMode"));
    if (control.kind !== "menu") throw new Error("Not a menu.");
    const other = control.choices.findIndex((choice) => !choice.isSelected);
    host.updateSettings.mockClear();
    await host.change(WORKSPACE, row("defaultThreadEnvMode"), {
      kind: "choose",
      choice: String(other),
    });
    expect(host.updateSettings).toHaveBeenCalledTimes(1);
    await host.until(() =>
      expect(page.row(row("defaultThreadEnvMode")).value).toBe(control.choices[other]!.label),
    );
  });

  it("changes a project's own defaults, which can be reset", async () => {
    host.addMachine(STUDIO, "Studio", "owner", current());
    host.sync([thread("a")]);
    const page = host.openPage(WORKSPACE);
    await host.until(() => page.row(`${STUDIO}.tasks.scope`));
    await host.change(WORKSPACE, `${STUDIO}.tasks.scope`, { kind: "choose", choice: "ryco" });
    const prefix = row("worktreeBranchPrefix", "ryco");
    await host.until(() => expect(page.row(prefix).isEnabled).toBe(true));
    host.updateSettings.mockClear();
    await host.change(WORKSPACE, prefix, { kind: "text", text: "feature" });
    expect(host.updateSettings.mock.calls[0]?.[0]).toMatchObject({
      projectPreferences: { ryco: expect.anything() },
    });
    await host.until(() => expect(page.row(`${prefix}.reset`).isEnabled).toBe(true));
  });

  it("picks the model in a sheet that closes", async () => {
    host.addMachine(STUDIO, "Studio", "owner", current());
    const page = host.openPage(WORKSPACE);
    await host.until(() =>
      expect(page.row(row("initialModelSelection")).control).toMatchObject({
        kind: "open",
        target: { kind: "sheet", page: "new-task-model", environmentId: STUDIO },
      }),
    );
    const reference = pageOf("new-task-model", { environmentId: STUDIO });
    const sheet = host.openPage(reference);
    await host.until(() => sheet.row("model.codex:gpt-fast"));
    await host.run("search", { ...reference, text: "nothing like it" });
    await host.until(() => sheet.row("empty"));
    await host.run("search", { ...reference, text: "fast" });
    await host.until(() => sheet.row("model.codex:gpt-fast"));
    host.updateSettings.mockClear();
    expect(await host.tap(reference, "model.codex:gpt-fast")).toEqual({ value: { isDone: true } });
    await eventually(() =>
      expect(host.updateSettings.mock.calls[0]?.[0]).toMatchObject({
        initialModelSelection: { model: "gpt-fast" },
      }),
    );
    sheet.close();
    page.close();
  });

  it("only shows them to a viewer", async () => {
    host.addMachine(STUDIO, "Studio", "client", current());
    const page = host.openPage(WORKSPACE);
    await host.until(() =>
      expect(page.row(row("defaultThreadEnvMode")).control).toEqual({ kind: "none" }),
    );
    expect(page.row(`${STUDIO}.tasks.notice`).control).toMatchObject({ kind: "note" });
  });

  it("switches the send review and the usage warnings", async () => {
    const page = host.openPage(WORKSPACE);
    for (const id of ["resume-review", "usage-limit-warnings"]) {
      const { control } = page.row(id);
      const isOn = control.kind === "switch" && control.isOn;
      await host.change(WORKSPACE, id, { kind: "switch", isOn: !isOn });
      await host.until(() => expect(page.row(id).control).toEqual({ kind: "switch", isOn: !isOn }));
    }
  });
});

describe("node storage", () => {
  const WORKSPACE = pageOf("workspace");
  const id = (name: string) => `${STUDIO}.storage.${name}`;
  const entry = {
    id: "w1",
    projectId: "ryco",
    category: "worktree",
    label: "old-branch",
    path: "/work/old-branch",
    bytes: 2048,
    sizeStatus: "complete",
    eligible: true,
    reason: "Archived",
  };
  const storage = () => ({
    scan: vi.fn(async () => ({
      scannedAt: minutesAgo(0),
      entries: [
        { ...entry, id: "r1", category: "repository", label: "ryco", eligible: false },
        entry,
      ],
      truncated: false,
      nextCursor: null,
      history: [],
    })),
    preview: vi.fn(async () => ({
      token: "review-1",
      expiresAt: new Date(NOW + 60_000).toISOString(),
      entries: [entry],
    })),
    execute: vi.fn(async () => ({
      results: [{ id: "w1", status: "removed", detail: "old-branch" }],
    })),
  });

  it("deletes nothing before the review was confirmed", async () => {
    const api = storage();
    await start({ api: { storage: api } });
    host.addMachine(STUDIO, "Studio", "owner", current());
    const page = host.openPage(WORKSPACE);
    expect(page.ids()).not.toContain(id("preview"));
    await host.tap(WORKSPACE, id("scan"));
    await host.until(() => expect(page.row(id("entry.w1")).value).toBe("2.0 KiB"));
    expect(page.row(id("entry.r1")).isEnabled).toBe(false);
    expect(page.row(id("preview")).isEnabled).toBe(false);
    await host.tap(WORKSPACE, id("entry.w1"));
    await host.until(() => expect(page.row(id("entry.w1")).label).toBe("✓ old-branch"));
    await host.tap(WORKSPACE, id("preview"));
    await host.until(() => page.row(id("delete.review-1")));
    expect(page.row(id("delete.review-1"))).toMatchObject({
      isDestructive: true,
      confirm: { title: "Delete reviewed data?" },
    });
    expect(api.execute).not.toHaveBeenCalled();
    await host.tap(WORKSPACE, id("delete.review-1"));
    await host.until(() => expect(page.row(id("result.w1")).label).toBe("removed: old-branch"));
  });

  it("asks before cleaning up by itself, and keeps a project's own policy", async () => {
    await start({ api: { storage: storage() } });
    host.addMachine(STUDIO, "Studio", "owner", current());
    const page = host.openPage(WORKSPACE);
    await host.tap(WORKSPACE, id("scan"));
    await host.until(() => page.row(id("automatic")));
    expect(page.row(id("automatic")).confirm?.title).toBe("Enable automatic cleanup?");
    await host.change(WORKSPACE, id("scope"), { kind: "choose", choice: "ryco" });
    await host.until(() => expect(page.row(id("policy")).label).toBe("Inherited node policy"));
    host.updateSettings.mockClear();
    await host.tap(WORKSPACE, id("completedWorktreeDays"));
    expect(host.updateSettings.mock.calls[0]?.[0]).toEqual({
      projectStorageRetention: {
        ryco: { automatic: false, completedWorktreeDays: 7, temporaryDataDays: null },
      },
    });
    await host.until(() => expect(page.row(id("policy")).label).toBe("Project policy"));
    await host.tap(WORKSPACE, id("inherit"));
    await host.until(() => expect(page.row(id("policy")).label).toBe("Inherited node policy"));
  });

  it("needs the owner", () => {
    host.addMachine(STUDIO, "Studio", "client", current());
    expect(host.openPage(WORKSPACE).row(id("scan"))).toMatchObject({
      isEnabled: false,
      detail: "Connect as the node owner and wait for synchronization.",
    });
  });
});

describe("sharing mode", () => {
  const WORKSPACE = pageOf("workspace");
  const chat = { environmentId: STUDIO, threadId: "a" };

  beforeEach(() => {
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("a", { tags: ["Private"] }), thread("b")]);
  });

  it("hides an open chat with a chosen tag until it is shown anyway", async () => {
    const page = host.openPage(WORKSPACE);
    const privacy = host.open("chatPrivacy", chat);
    await host.change(WORKSPACE, "tag.private", { kind: "switch", isOn: true });
    expect(privacy.read().state.hidden).toBeNull();
    await host.run("reportDevice", { languages: ["en"], isScreenCaptured: true });
    await host.until(() => expect(privacy.read().state.hidden?.showLabel).toBe("Show anyway"));
    expect(page.row("sharing-mode")).toMatchObject({
      isEnabled: false,
      control: { kind: "switch", isOn: true },
    });
    await host.run("showHiddenChat", chat);
    await host.until(() => expect(privacy.read().state.hidden).toBeNull());

    // The next sharing hides it again.
    await host.run("reportDevice", { languages: ["en"], isScreenCaptured: false });
    await host.run("reportDevice", { languages: ["en"], isScreenCaptured: true });
    await host.until(() => expect(privacy.read().state.hidden).not.toBeNull());
  });

  it("takes private chats out of the list", async () => {
    const chats = host.openTopic<ChatsList>("chats.list", {});
    host.openPage(WORKSPACE);
    expect(JSON.stringify(chats.read())).toContain("Chat a");
    await host.change(WORKSPACE, "tag.private", { kind: "switch", isOn: true });
    await host.change(WORKSPACE, "sharing-mode", { kind: "switch", isOn: true });
    const listed = JSON.stringify(chats.read());
    expect(listed).not.toContain("Chat a");
    expect(listed).toContain("Chat b");
    chats.close();
  });
});

describe("provider accounts", () => {
  it("states each account in the chosen language", async () => {
    host.addMachine(STUDIO, "Studio", "owner", current());
    const page = host.openPage(pageOf("accounts"));
    const values = () =>
      page.read().lists.sections.flatMap(({ rows }) => rows.map(({ value }) => value));
    await host.until(() => expect(values()).toContain("Signed in"));
    await host.run("reportDevice", { languages: ["de-DE"], isScreenCaptured: false });
    await host.until(() => expect(values()).toContain("Angemeldet"));
    expect(values()).not.toContain("Signed in");
  });

  const reference = { environmentId: STUDIO, instanceId: "codex" };
  const provider = (fields: Partial<ServerProvider>): ServerProvider => ({
    ...testNodeConfig().providers[0]!,
    status: "error",
    auth: { status: "unauthenticated" },
    ...fields,
  });
  const signInState = (patch: Partial<ProviderSignInState> = {}): ProviderSignInState => ({
    instanceId: ProviderInstanceId.make("codex"),
    phase: "idle",
    flowId: null,
    method: "codexDeviceCode",
    unavailableReason: null,
    interaction: null,
    expiresAt: null,
    message: null,
    ...patch,
  });
  /** A machine whose provider can be signed in to. */
  const startSignIn = async () => {
    let listener: (event: unknown) => void = () => undefined;
    const api = {
      subscribe: vi.fn((_input: unknown, listen: typeof listener) => {
        listener = listen;
        return () => undefined;
      }),
      start: vi.fn(async () => signInState({ phase: "starting", flowId: "f1" })),
      respond: vi.fn(async () => undefined),
      cancel: vi.fn(async () => signInState({ phase: "cancelled", flowId: "f1" })),
    };
    await start({ api: { providerSignIn: api } });
    host.addMachine(
      STUDIO,
      "Studio",
      "owner",
      current((config) => ({
        ...config,
        environment: {
          ...config.environment,
          capabilities: { ...config.environment.capabilities, providerSignIn: true },
        },
        providers: [provider({})],
      })),
    );
    return { api, emit: (event: unknown) => listener(event) };
  };

  it("says what to do without a machine", () => {
    expect(host.openPage(pageOf("accounts")).row("none").label).toBe("No machine connected");
  });

  it("offers the sign-in and follows its code", async () => {
    const { api, emit } = await startSignIn();
    const page = host.openPage(pageOf("accounts"));
    expect(page.rows()[0]!.control).toEqual({
      kind: "open",
      target: { kind: "sign-in", ...reference },
    });
    const sheet = host.open("signIn", reference);
    expect(sheet.read().state).toMatchObject({ isWorking: true, start: { isEnabled: false } });
    emit({ type: "state", state: signInState() });
    await host.until(() => expect(sheet.read().state.start?.isEnabled).toBe(true));
    await host.run("runSignIn", { ...reference, action: "start", text: "" });
    expect(api.start).toHaveBeenCalled();
    emit({
      type: "state",
      state: signInState({
        phase: "waiting",
        flowId: "f1",
        expiresAt: new Date(NOW + 90_000).toISOString(),
        interaction: {
          type: "deviceCode",
          verificationUrl: "https://example.com/device",
          userCode: "ABCD-1234",
        },
      } as Partial<ProviderSignInState>),
    });
    await host.until(() =>
      expect(sheet.read().state).toMatchObject({
        message: null,
        code: { url: "https://example.com/device", code: "ABCD-1234", opens: true },
        expiresIn: "1:30",
        cancel: { isEnabled: true },
      }),
    );
    emit({ type: "state", state: signInState({ phase: "succeeded", flowId: "f1" }) });
    await host.until(() =>
      expect(sheet.read().state).toMatchObject({ message: "Signed in.", start: null, code: null }),
    );
    sheet.close();
  });

  it("shows a terminal login's text and sends it a line", async () => {
    const { api, emit } = await startSignIn();
    const sheet = host.open("signIn", reference);
    emit({
      type: "state",
      state: signInState({
        phase: "waiting",
        flowId: "f1",
        method: "terminal",
        interaction: { type: "terminal", cols: 80, rows: 24 },
      } as Partial<ProviderSignInState>),
    });
    emit({
      type: "output",
      flowId: "f1",
      offset: 0,
      data: "Open https://example.com/login\r\nPaste the code: ",
      reset: true,
    });
    await host.until(() =>
      expect(sheet.read().state.terminal?.link).toBe("https://example.com/login"),
    );
    expect(sheet.read().lists.output[0]).toMatchObject({
      text: expect.stringContaining("Paste the code"),
    });
    await host.run("runSignIn", { ...reference, action: "send", text: "1234" });
    await eventually(() => expect(api.respond).toHaveBeenCalled());
    sheet.close();
  });
});

it("stamps a shared setting with the identity this phone already has", async () => {
  const keys = settingsSharingStorageKeys({ kind: "local" });
  const storage = new Map([[keys.clientId, JSON.stringify("expo-phone")]]);
  await start({ storage });
  host.addMachine(
    STUDIO,
    "Studio",
    "owner",
    current((config) => ({
      ...config,
      environment: {
        ...config.environment,
        capabilities: {
          ...config.environment.capabilities,
          settingsSharingVersion: SETTINGS_SHARING_VERSION,
        },
      },
    })),
  );
  const inbox = pageOf("inbox");
  host.openPage(inbox);
  await settle();
  host.updateSettings.mockClear();
  await host.tap(inbox, "days.7");
  expect(JSON.stringify(host.updateSettings.mock.calls[0]?.[0])).toContain("expo-phone");
  expect(storage.get(keys.clientId)).toBe(JSON.stringify("expo-phone"));
});
