import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  LAPTOP,
  minutesAgo,
  project,
  running,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { eventually } from "../../../test/support/eventually.ts";
import { projectsContract } from "./contract.ts";
import { projectsFeature } from "./feature.ts";

const RYCO = { environmentId: STUDIO, projectId: "ryco" };
const browse = vi.fn();
let host: Awaited<ReturnType<typeof start>>;

async function start() {
  const started = await startMachinesHost(projectsContract, projectsFeature, {
    api: {
      filesystem: { browse },
      vcs: {
        refreshStatus: async () => ({ refName: "main" }),
        onStatus: () => () => undefined,
      },
    },
  });
  started.addMachine(STUDIO, "Mac Studio");
  started.sync(
    [
      thread("new", { updatedAt: minutesAgo(1) }),
      thread("busy", { ...running("busy"), updatedAt: minutesAgo(20) }),
      thread("elsewhere", { projectId: "site" }),
    ],
    { projects: [project("ryco", "ryco"), project("site", "site")] },
  );
  return started;
}

beforeEach(async () => {
  browse.mockReset();
  host = await start();
});
afterEach(() => host.dispose());

describe("a project's page", () => {
  it("shows where it lives and its chats, those at work first", async () => {
    const page = host.open("page", RYCO);
    await eventually(() => expect(page.read().state.branch).toBe("main"));
    expect(page.read().state).toMatchObject({
      title: "ryco",
      path: "/work/ryco",
      machine: "Mac Studio",
      canChange: true,
      missing: null,
    });
    expect(page.read().lists.chats.map((chat) => chat.threadId)).toEqual(["busy", "new"]);
  });

  it("offers its notes where the machine keeps them", () => {
    expect(host.open("page", RYCO).read().state.notesAvailable).toBe(false);
    host.addMachine(LAPTOP, "Laptop", "owner", (config) => ({
      ...config,
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, worktreeNotes: true },
      },
    }));
    const page = host.open("page", { ...RYCO, environmentId: LAPTOP });
    expect(page.read().state.notesAvailable).toBe(true);
  });

  it("says that a project is gone", async () => {
    const page = host.open("page", { ...RYCO, projectId: "gone" });
    await eventually(() => expect(page.read().state.missing).not.toBeNull());
  });

  it("renames and removes the project on its machine", async () => {
    await host.runCommand("projects.rename", { ...RYCO, title: " Ryco app " });
    const { chats } = host.open("page", RYCO).read().state.removal;
    await host.runCommand("projects.remove", { ...RYCO, chats });
    expect(host.commands()).toMatchObject([
      { type: "project.meta.update", projectId: "ryco", title: "Ryco app" },
      {
        type: "project.delete",
        projectId: "ryco",
        force: true,
        expectedThreadIds: ["busy", "new"],
        expectedUpdatedAt: expect.any(String),
      },
    ]);
  });

  it("does not remove a chat that the question did not name", async () => {
    const page = host.open("page", RYCO);
    expect(page.read().state.removal).toMatchObject({ chats: { count: 2 } });
    expect(page.read().state.removal.detail).toContain("Files on disk are not touched");
    const { chats } = page.read().state.removal;
    expect(JSON.stringify(chats)).not.toContain("busy");
    host.sync([thread("new"), thread("replacement")]);
    const answer = await host.runCommand("projects.remove", { ...RYCO, chats });
    expect(JSON.stringify(answer.error)).toContain("nothing was removed");
    expect(host.commands()).toEqual([]);
  });

  it("says that the machine is away when it never sent the project", async () => {
    host.addMachine(LAPTOP, "Laptop");
    const page = host.open("page", { environmentId: LAPTOP, projectId: "x" });
    expect(page.read().state.loading).toBe(true);
    host.setSocketOpen(LAPTOP, false);
    await eventually(() =>
      expect(page.read().state).toMatchObject({
        loading: false,
        missing: { title: "Machine not connected" },
      }),
    );
  });
});

describe("adding a project", () => {
  it("adds the folder that was chosen", async () => {
    const answer = await host.runCommand("projects.addFolder", {
      environmentId: STUDIO,
      path: "/work/new",
    });
    expect(answer.error).toBeUndefined();
    expect(host.commands()).toMatchObject([
      { type: "project.create", workspaceRoot: "/work/new", title: "new" },
    ]);
  });

  it("starts in the only folder a machine shares", async () => {
    host.addMachine(LAPTOP, "Laptop", undefined, (config) => ({
      ...config,
      workspaceAccessRoot: "/srv/code",
    }));
    browse.mockResolvedValue({ parentPath: "/srv/code/", entries: [] });
    await host.runCommand("projects.browse", { environmentId: LAPTOP, path: null });
    expect(browse).toHaveBeenCalledWith({ partialPath: "/srv/code/" });
  });

  it("opens the project a folder is in already", async () => {
    const answer = await host.runCommand("projects.addFolder", {
      environmentId: STUDIO,
      path: "/work/ryco",
    });
    expect(answer.value).toEqual({ projectId: "ryco" });
    expect(host.commands()).toEqual([]);
  });
});

describe("project settings", () => {
  const folder = { previous: "/work/ryco", draft: "  /work/new  " };
  const instructions = { previous: null, draft: "  Run tests.  " };
  const editing = { ...RYCO, folder, instructions };

  it("keeps checkouts separate and refuses changes for a read-only role", async () => {
    host.addMachine(LAPTOP, "Laptop", "client");
    host.sync([], { environmentId: LAPTOP, projects: [project("ryco", "elsewhere")] });
    const page = host.open("settings", { ...editing, environmentId: LAPTOP });
    expect(page.read().state).toMatchObject({
      name: "elsewhere",
      currentFolder: "/work/elsewhere",
      canChangeFolder: false,
      canSaveInstructions: false,
      unavailable: expect.stringContaining("view-only"),
    });
    const answer = await host.runCommand("projects.saveInstructions", {
      ...RYCO,
      environmentId: LAPTOP,
      ...instructions,
    });
    expect(answer.error?.code).toBe("failed");
    expect(host.commands()).toEqual([]);
  });

  it("accepts exactly the character limit but does not resave unchanged text", async () => {
    const page = host.open("settings", { ...RYCO, folder: null, instructions: null });
    const max = page.read().state.maxCharacters;
    await host.runCommand("projects.saveInstructions", { ...RYCO, previous: null, draft: "  " });
    expect(host.commands()).toEqual([]);
    const exact = "x".repeat(max);
    const result = await host.runCommand("projects.saveInstructions", {
      ...RYCO,
      previous: null,
      draft: exact,
    });
    expect(result.error).toBeUndefined();
    expect(host.commands()).toMatchObject([{ customSystemPrompt: exact }]);
  });

  it("uses the reviewed folder and only changes the field being saved", async () => {
    const page = host.open("settings", editing);
    expect(page.read().state).toMatchObject({
      name: "ryco",
      currentFolder: folder.previous,
      unavailable: null,
      canChangeFolder: true,
      canSaveInstructions: true,
      confirmFolder: expect.stringContaining("/work/new"),
    });
    expect(host.commands()).toEqual([]);
    await host.runCommand("projects.changeRoot", { ...RYCO, ...folder });
    await host.runCommand("projects.saveInstructions", { ...RYCO, ...instructions });
    expect(host.commands()).toMatchObject([
      { type: "project.meta.update", projectId: "ryco", workspaceRoot: "/work/new" },
      { type: "project.meta.update", projectId: "ryco", customSystemPrompt: "Run tests." },
    ]);
    expect(host.commands()[0]).not.toHaveProperty("customSystemPrompt");
    expect(host.commands()[1]).not.toHaveProperty("workspaceRoot");
  });

  it("rejects stale drafts after either setting changed and allows an explicit clear", async () => {
    const page = host.open("settings", editing);
    host.sync([], {
      projects: [
        project("ryco", "ryco", { workspaceRoot: "/work/moved", customSystemPrompt: "Keep this." }),
      ],
    });
    await eventually(() =>
      expect(page.read().state).toMatchObject({
        canChangeFolder: false,
        canSaveInstructions: false,
        savedInstructions: "Keep this.",
        currentFolder: "/work/moved",
      }),
    );
    expect((await host.runCommand("projects.changeRoot", { ...RYCO, ...folder })).error?.code).toBe(
      "failed",
    );
    expect(
      (await host.runCommand("projects.saveInstructions", { ...RYCO, ...instructions })).error
        ?.code,
    ).toBe("failed");
    expect(host.commands()).toEqual([]);
    await host.runCommand("projects.saveInstructions", {
      ...RYCO,
      previous: "Keep this.",
      draft: "  ",
    });
    expect(host.commands()).toMatchObject([{ customSystemPrompt: null }]);
  });

  it("localizes validation, refuses invalid drafts and leaves the input alone", async () => {
    const max = host.open("settings", editing).read().state.maxCharacters;
    const badFolder = { ...folder, draft: "relative" };
    const tooLong = { ...instructions, draft: "x".repeat(max + 1) };
    const page = host.open("settings", { ...RYCO, folder: badFolder, instructions: tooLong });
    const previous = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
      await eventually(() =>
        expect(page.read().state).toMatchObject({
          texts: { title: "Projekteinstellungen" },
          canChangeFolder: false,
          canSaveInstructions: false,
          instructionsError: expect.stringContaining("Kürze"),
          counterTone: "danger",
          folderError: expect.stringContaining("Pfad"),
        }),
      );
      await host.runCommand("projects.changeRoot", { ...RYCO, ...badFolder });
      await host.runCommand("projects.saveInstructions", { ...RYCO, ...tooLong });
      expect(host.commands()).toEqual([]);
    } finally {
      await i18n.select(previous);
    }
  });

  it("cannot use an old confirmation after disconnect or on a missing project", async () => {
    const page = host.open("settings", editing);
    expect(page.read().state.canChangeFolder).toBe(true);
    await host.runCommand("projects.changeRoot", { ...RYCO, ...folder, projectId: "gone" });
    host.setSocketOpen(STUDIO, false);
    await eventually(() => expect(page.read().state.canChangeFolder).toBe(false));
    await host.runCommand("projects.changeRoot", { ...RYCO, ...folder });
    await host.runCommand("projects.saveInstructions", { ...RYCO, ...instructions });
    expect(host.commands()).toEqual([]);
  });
});

describe("the project settings header and machines", () => {
  const existing = { ...RYCO, folder: null, instructions: null };
  it("offers a copy only after the other machine has sent its shell", async () => {
    host.addMachine(LAPTOP, "Laptop", "owner");
    const page = host.open("settings", existing);
    expect(page.read().state.copyTargets).toEqual([]);
    host.sync([], { environmentId: LAPTOP, projects: [] });
    await eventually(() =>
      expect(page.read().state.copyTargets).toMatchObject([
        { ...RYCO, targetEnvironmentId: LAPTOP },
      ]),
    );
    host.goOffline(LAPTOP);
    await eventually(() => expect(page.read().state.copyTargets).toEqual([]));
  });
  it("keeps the original project and image when a confirmation is stale", async () => {
    host.sync([], { projects: [project("ryco", "ryco", { customAvatarContentHash: "previous" })] });
    const page = host.open("settings", existing);
    expect(page.read().state.customImage?.revision).toBe("previous");
    host.sync([], { projects: [project("ryco", "ryco", { customAvatarContentHash: "new" })] });
    const rejected = await host.run("clearImage", { ...RYCO, revision: "previous" });
    expect(rejected.error?.code).toBe("failed");
    expect(host.commands()).toEqual([]);
    expect((await host.run("clearImage", { ...RYCO, revision: "new" })).error).toBeUndefined();
    expect(host.commands()).toMatchObject([
      { type: "project.avatar.set", projectId: "ryco", contentHash: null },
    ]);
  });
  it("updates group and checkout labels and hides machine-specific settings from a viewer", async () => {
    host.addMachine(LAPTOP, "Laptop", "client");
    host.sync([], { environmentId: LAPTOP });
    const page = host.open("settings", { ...existing, environmentId: LAPTOP });
    const selection = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
      await eventually(() =>
        expect(page.read().state.groups[0]?.sections[0]).toEqual({
          id: "devices",
          label: "Rechner",
        }),
      );
      const state = page.read().state;
      expect(state.canEdit).toBe(false);
      expect(state.checkouts[0]).toMatchObject({ current: true, label: "Laptop" });
      expect(state.groups.flatMap((group) => group.sections.map((row) => row.id))).toEqual([
        "devices",
        "location",
        "repository",
        "workspaces",
        "actions",
        "instructions",
        "danger",
      ]);
    } finally {
      await i18n.select(selection);
    }
  });
  it("refuses rename, deletion and image reset on a cached copy even after reconnecting", async () => {
    host.sync([], { projects: [project("ryco", "ryco", { customAvatarContentHash: "image" })] });
    const { chats } = host.open("page", RYCO).read().state.removal;
    host.goOffline(STUDIO);
    host.setSocketOpen(STUDIO, true);
    await host.run("rename", { ...RYCO, title: "Other" });
    await host.run("remove", { ...RYCO, chats });
    await host.run("clearImage", { ...RYCO, revision: "image" });
    expect(host.commands()).toEqual([]);
  });
});
