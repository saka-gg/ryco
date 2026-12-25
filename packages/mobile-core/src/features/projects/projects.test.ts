import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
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

  it("says that a project is gone", async () => {
    const page = host.open("page", { ...RYCO, projectId: "gone" });
    await eventually(() => expect(page.read().state.missing).not.toBeNull());
  });

  it("renames and removes the project on its machine", async () => {
    await host.runCommand("projects.rename", { ...RYCO, title: " Ryco app " });
    await host.runCommand("projects.remove", RYCO);
    expect(host.commands()).toMatchObject([
      { type: "project.meta.update", projectId: "ryco", title: "Ryco app" },
      { type: "project.delete", projectId: "ryco" },
    ]);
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

  it("opens the project a folder is in already", async () => {
    const answer = await host.runCommand("projects.addFolder", {
      environmentId: STUDIO,
      path: "/work/ryco",
    });
    expect(answer.value).toEqual({ projectId: "ryco" });
    expect(host.commands()).toEqual([]);
  });
});
