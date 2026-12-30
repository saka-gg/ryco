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
    await host.runCommand("projects.remove", { ...RYCO, chats: 2 });
    expect(host.commands()).toMatchObject([
      { type: "project.meta.update", projectId: "ryco", title: "Ryco app" },
      { type: "project.delete", projectId: "ryco", force: true },
    ]);
  });

  it("does not remove a chat that the question did not name", async () => {
    const page = host.open("page", RYCO);
    expect(page.read().state.removal).toMatchObject({ chats: 2 });
    expect(page.read().state.removal.detail).toContain("Files on disk are not touched");
    const answer = await host.runCommand("projects.remove", { ...RYCO, chats: 1 });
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
