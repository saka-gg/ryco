import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  LAPTOP,
  minutesAgo,
  project,
  startMachinesHost,
  STUDIO,
} from "../../../test/support/chatsHost.ts";
import { projectToolsSettingsContract } from "./contract.ts";
import { projectToolsSettingsFeature } from "./feature.ts";

const ref = { environmentId: STUDIO, projectId: "ryco" };
const checkout = { ...ref, cwd: "/work/ryco" };
const script = {
  id: "test",
  name: "Test",
  command: "bun run test",
  icon: "test",
  runOnWorktreeCreate: true,
} as const;
const draft = {
  name: " Test ",
  command: "  bun run lint\nbun run test  ",
  icon: "lint",
  runOnWorktreeCreate: true,
} as const;
const origin = { name: "origin", url: "git@example.test:ryco/fork.git", ownerRepo: "ryco/fork" };
const upstream = { name: "upstream", url: "https://example.test/ryco/project.git" };
const identity = {
  canonicalKey: "example.test/ryco/project",
  locator: { source: "git-remote", remoteName: upstream.name, remoteUrl: upstream.url },
  remotes: [origin, upstream],
};
const refreshStatus = vi.fn<() => Promise<{ isRepo: boolean }>>();
const init = vi.fn<() => Promise<void>>();
const start = () =>
  startMachinesHost(projectToolsSettingsContract, projectToolsSettingsFeature, {
    api: { vcs: { refreshStatus, init } },
  });
let host: Awaited<ReturnType<typeof start>>;
const sync = (fields: Record<string, unknown> = {}) =>
  host.sync([], {
    projects: [project("ryco", "ryco", { scripts: [script], ...fields })],
  });

beforeEach(async () => {
  refreshStatus.mockReset().mockResolvedValue({ isRepo: true });
  init.mockReset().mockResolvedValue(undefined);
  host = await start();
  host.addMachine(STUDIO, "Studio");
  sync();
});
afterEach(() => host.dispose());

describe("the checkout's repository", () => {
  it("projects remotes and automatic selection, and only writes the preference", async () => {
    sync({ repositoryIdentity: identity, preferredRemoteName: "removed" });
    const page = host.open("page", ref);
    expect(page.read().state).toMatchObject({
      cwd: checkout.cwd,
      canChoose: true,
      canInitialize: false,
      repository: { preferred: null, automatic: { selected: true, detail: "Currently upstream" } },
    });
    expect(page.read().lists.remotes).toMatchObject([
      {
        name: "origin",
        location: "ryco/fork",
        browserUrl: "https://example.test/ryco/fork",
        openLabel: "Open origin in the browser",
      },
      { name: "upstream", browserUrl: "https://example.test/ryco/project" },
    ]);
    expect(refreshStatus).not.toHaveBeenCalled();
    expect(
      (await host.run("chooseRemote", { ...checkout, previous: null, remoteName: "origin" })).error,
    ).toBeUndefined();
    sync({ repositoryIdentity: identity, preferredRemoteName: "origin" });
    await host.until(() => expect(page.read().lists.remotes[0]?.selected).toBe(true));
    await host.run("chooseRemote", { ...checkout, previous: "origin", remoteName: null });
    expect(host.commands()).toMatchObject([
      { type: "project.meta.update", projectId: "ryco", preferredRemoteName: "origin" },
      { type: "project.meta.update", projectId: "ryco", preferredRemoteName: null },
    ]);
    expect(host.commands()[0]).not.toHaveProperty("scripts");
    expect(host.commands()[0]?.expectedUpdatedAt).toBe(minutesAgo(900));
  });

  it("keeps remote credentials out of the list and browser links", async () => {
    const privateRemote = {
      name: "work",
      url: "https://user:private@example.test/ryco/private.git?fixture=secret#fragment",
    };
    sync({
      repositoryIdentity: {
        ...identity,
        remotes: [
          privateRemote,
          {
            name: "ssh",
            url: "ssh://git:private@example.test/ryco/project.git?fixture=secret#fragment",
          },
          { name: "fork", url: "git@example.test:ryco/fork.git" },
        ],
      },
      preferredRemoteName: "gone",
    });
    const page = host.open("page", ref);
    expect(page.read().lists.remotes).toMatchObject([
      {
        location: "https://example.test/ryco/private.git",
        browserUrl: "https://example.test/ryco/private",
      },
      {
        location: "ssh://example.test/ryco/project.git",
        browserUrl: "https://example.test/ryco/project",
      },
      { location: "example.test:ryco/fork.git", browserUrl: "https://example.test/ryco/fork" },
    ]);
    await host.run("chooseRemote", { ...checkout, previous: null, remoteName: null });
    expect(host.commands()).toMatchObject([{ preferredRemoteName: null }]);
  });

  it("rejects removed remotes, changed preferences, and choosing with one remote", async () => {
    sync({ repositoryIdentity: identity, preferredRemoteName: "origin" });
    expect(
      (await host.run("chooseRemote", { ...checkout, previous: null, remoteName: "upstream" }))
        .error?.code,
    ).toBe("failed");
    expect(
      (await host.run("chooseRemote", { ...checkout, previous: "origin", remoteName: "gone" }))
        .error?.code,
    ).toBe("failed");
    sync({ repositoryIdentity: { ...identity, remotes: [upstream] } });
    const page = host.open("page", ref);
    expect(page.read().state).toMatchObject({ canChoose: false, repository: { automatic: null } });
    expect(
      (await host.run("chooseRemote", { ...checkout, previous: null, remoteName: "upstream" }))
        .error?.code,
    ).toBe("failed");
    expect(host.commands()).toEqual([]);
  });

  it("rechecks the actual folder and removes the initialize button on success", async () => {
    refreshStatus.mockResolvedValue({ isRepo: false });
    const page = host.open("page", ref);
    await host.until(() => expect(page.read().state.canInitialize).toBe(true));
    expect(page.read().state.repository.initialize).toBe("Initialize git");
    expect((await host.run("initializeGit", checkout)).error).toBeUndefined();
    expect(init).toHaveBeenCalledWith({ cwd: checkout.cwd });
    expect(refreshStatus).toHaveBeenCalledTimes(2);
    await host.until(() =>
      expect(page.read().state).toMatchObject({
        canInitialize: false,
        repository: { initialize: null, empty: { title: "No remote" } },
      }),
    );
  });

  it("does not reinitialize a folder that just became a repository", async () => {
    refreshStatus.mockResolvedValueOnce({ isRepo: false });
    const page = host.open("page", ref);
    await host.until(() => expect(page.read().state.canInitialize).toBe(true));
    expect((await host.run("initializeGit", checkout)).error).toBeUndefined();
    expect(init).not.toHaveBeenCalled();
    await host.until(() => expect(page.read().state.repository.initialize).toBeNull());
  });

  it("ignores a late answer from a different folder and rejects a stale init command", async () => {
    const paused = Promise.withResolvers<{ isRepo: boolean }>();
    refreshStatus.mockReturnValueOnce(paused.promise);
    const page = host.open("page", ref);
    sync({ workspaceRoot: "/work/moved" });
    await host.until(() => expect(refreshStatus).toHaveBeenCalledWith({ cwd: "/work/moved" }));
    paused.resolve({ isRepo: false });
    const result = await host.run("initializeGit", checkout);
    expect(result.error?.code).toBe("failed");
    expect(page.read().state).toMatchObject({ cwd: "/work/moved", canInitialize: false });
    expect(init).not.toHaveBeenCalled();
  });

  it("never initializes on unknown status or after the machine disconnects during the check", async () => {
    refreshStatus.mockRejectedValueOnce(new Error("offline"));
    expect((await host.run("initializeGit", checkout)).error?.code).toBe("failed");
    const paused = Promise.withResolvers<{ isRepo: boolean }>();
    refreshStatus.mockReturnValueOnce(paused.promise);
    const result = host.run("initializeGit", checkout);
    await host.until(() => expect(refreshStatus).toHaveBeenCalledTimes(2));
    host.goOffline(STUDIO);
    paused.resolve({ isRepo: false });
    expect((await result).error?.code).toBe("failed");
    expect(init).not.toHaveBeenCalled();
  });
});

describe("project actions", () => {
  it("keeps user input, gives each action a stable id and only sets up worktrees once", async () => {
    const page = host.open("page", ref);
    expect(page.read().lists.actions).toMatchObject([
      { id: "test", setup: "setup", editLabel: "Edit Test", action: script },
    ]);
    const editor = host.open("editor", { ...checkout, previous: null, draft: null });
    expect(editor.read().state).toMatchObject({
      canSave: false,
      canDelete: false,
      validation: null,
      editor: { initial: { name: "", icon: "play" }, removal: null },
    });
    expect(
      (await host.run("saveAction", { ...checkout, previous: null, draft })).error,
    ).toBeUndefined();
    expect(host.commands()).toMatchObject([
      {
        scripts: [
          { ...script, runOnWorktreeCreate: false },
          {
            id: "test-2",
            name: "Test",
            command: "bun run lint\nbun run test",
            icon: "lint",
            runOnWorktreeCreate: true,
          },
        ],
      },
    ]);
  });

  it("blocks a second write during a save and lets the original action be retried after failure", async () => {
    const paused = Promise.withResolvers<unknown>();
    host.dispatchCommand.mockReturnValueOnce(paused.promise);
    const input = { ...checkout, previous: script, draft };
    const editor = host.open("editor", input);
    const first = host.run("saveAction", input);
    await host.until(() =>
      expect(editor.read().state).toMatchObject({
        canSave: false,
        canDelete: false,
        editor: { save: "Saving…" },
      }),
    );
    expect((await host.run("deleteAction", { ...checkout, previous: script })).error?.code).toBe(
      "failed",
    );
    expect(host.commands()).toHaveLength(1);
    paused.reject(new Error("No connection"));
    expect((await first).error?.message).toBe("The action could not be saved.");
    await host.until(() => expect(editor.read().state.canSave).toBe(true));
    expect((await host.run("saveAction", input)).error).toBeUndefined();
  });

  it("guards the entire list against successive edits before the updated shell arrives", async () => {
    const revision = minutesAgo(1);
    const latest = minutesAgo(0);
    const other = { ...script, id: "other", name: "Other", runOnWorktreeCreate: false };
    sync({ scripts: [script, other], updatedAt: revision });
    // The server compares expectedUpdatedAt against its live project, even when the shell lags.
    let version = revision;
    host.dispatchCommand.mockImplementation(async ({ expectedUpdatedAt }) => {
      if (expectedUpdatedAt !== version) throw new Error("The project changed.");
      version = latest;
      return { sequence: 2 };
    });
    const changed = { ...script, name: "Checks" };
    expect(
      (await host.run("saveAction", { ...checkout, previous: script, draft: changed })).error,
    ).toBeUndefined();
    const deletion = { ...checkout, previous: other };
    expect((await host.run("deleteAction", deletion)).error?.code).toBe("failed");
    sync({ scripts: [changed, other], updatedAt: latest });
    expect((await host.run("deleteAction", deletion)).error).toBeUndefined();
    expect(host.commands()).toMatchObject([
      { expectedUpdatedAt: revision, scripts: [changed, other] },
      { expectedUpdatedAt: revision },
      { expectedUpdatedAt: latest, scripts: [changed] },
    ]);
  });

  it("edits one action in the latest list and confirms deletion against the original", async () => {
    const other = { ...script, id: "other", name: "Other", runOnWorktreeCreate: false };
    const editor = host.open("editor", { ...checkout, previous: script, draft });
    sync({ scripts: [script, other] });
    expect(editor.read().state).toMatchObject({
      canDelete: true,
      canSave: true,
      editor: { removal: { title: 'Delete "Test"?' } },
    });
    await host.run("saveAction", {
      ...checkout,
      previous: script,
      draft: { ...draft, name: " Checks " },
    });
    expect(host.commands()[0]).toMatchObject({ scripts: [{ id: "test", name: "Checks" }, other] });
    const saved = { ...script, name: "Checks", command: draft.command.trim(), icon: draft.icon };
    sync({ scripts: [saved, other], updatedAt: minutesAgo(1) });
    await host.run("deleteAction", { ...checkout, previous: saved });
    expect(host.commands()[1]).toMatchObject({ scripts: [other] });
  });

  it("disables the open sheet after an action changes, without overwriting the draft", async () => {
    const params = { ...checkout, previous: script, draft };
    const editor = host.open("editor", params);
    sync({ scripts: [{ ...script, command: "changed" }] });
    await host.until(() =>
      expect(editor.read().state).toMatchObject({
        canDelete: false,
        canSave: false,
        unavailable: expect.stringContaining("changed"),
      }),
    );
    expect((await host.run("saveAction", params)).error?.code).toBe("failed");
    expect((await host.run("deleteAction", { ...checkout, previous: script })).error?.code).toBe(
      "failed",
    );
    expect(host.commands()).toEqual([]);
  });

  it("keeps the entire checkout read-only for a viewer on another machine", async () => {
    host.addMachine(LAPTOP, "Laptop", "client");
    host.sync([], {
      environmentId: LAPTOP,
      projects: [project("ryco", "ryco", { scripts: [script], repositoryIdentity: identity })],
    });
    const other = { ...checkout, environmentId: LAPTOP };
    const page = host.open("page", { ...ref, environmentId: LAPTOP });
    expect(page.read().state).toMatchObject({
      canChoose: false,
      canEdit: false,
      unavailable: expect.stringContaining("view-only"),
    });
    expect(
      (await host.run("chooseRemote", { ...other, previous: null, remoteName: "origin" })).error
        ?.code,
    ).toBe("failed");
    expect((await host.run("saveAction", { ...other, previous: null, draft })).error?.code).toBe(
      "failed",
    );
    expect((await host.run("deleteAction", { ...other, previous: script })).error?.code).toBe(
      "failed",
    );
    expect((await host.run("initializeGit", other)).error?.code).toBe("failed");
    expect(init).not.toHaveBeenCalled();
    expect(host.commands()).toEqual([]);
  });

  it("localizes open sections, icons, deletion and validation, and never writes a blank field", async () => {
    const previousLanguage = i18n.getSnapshot().selection;
    const page = host.open("page", ref);
    const params = { ...checkout, previous: script, draft: { ...draft, command: " \n " } };
    const editor = host.open("editor", params);
    try {
      await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
      await host.until(() =>
        expect(editor.read().state).toMatchObject({
          canSave: false,
          validation: "Gib einen Befehl ein.",
          editor: {
            title: "Aktion bearbeiten",
            icons: [{ id: "play", label: "Ausführen" }, {}, {}, {}, {}, {}],
            removal: { title: "„Test“ löschen?" },
          },
        }),
      );
      expect(page.read().state).toMatchObject({
        actionsTitle: "Aktionen",
        repository: { empty: { title: "Kein Remote" } },
      });
      expect((await host.run("saveAction", params)).error?.message).toBe("Gib einen Befehl ein.");
      expect(
        (await host.run("saveAction", { ...params, draft: { ...draft, name: "  " } })).error
          ?.message,
      ).toBe("Gib einen Namen ein.");
      expect(host.commands()).toEqual([]);
    } finally {
      await i18n.select(previousLanguage);
    }
  });
});
