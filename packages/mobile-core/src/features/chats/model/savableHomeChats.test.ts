import { ThreadId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import type { HomeChats } from "../homeChats.ts";
import { homeChat as chat, homeGroupSource, recorded, startedBy } from "./homeChatFixture.ts";
import { groupHomeChats } from "./homeGroupModel.ts";
import type { HomeChat } from "./homeListModel.ts";
import { savableHomeChats } from "./savableHomeChats.ts";

type Workspace = HomeChats["workspace"];
const homeOf = (
  chats: ReadonlyArray<HomeChat>,
  fields?: Parameters<typeof homeGroupSource>[1],
  worktrees: ReadonlyArray<string> = [],
): HomeChats => {
  const { threads, environments } = homeGroupSource(chats, fields);
  return {
    workspace: {
      threads,
      environments: environments.map((of) => ({ ...of, connectionState: "connected" })),
      projects: [],
      worktrees: worktrees.map(
        (id) =>
          ({ id, environmentId: chats[0]!.row.environmentId }) as Workspace["worktrees"][number],
      ),
    } as Workspace,
    chats,
    byKey: new Map(chats.map((of) => [of.key, of])),
    lineageByKey: new Map(chats.map(({ key, row }) => [key, row.lineage ?? null])),
  };
};
const groupsOf = ({ chats, workspace }: HomeChats) =>
  groupHomeChats(chats, { ...workspace, away: new Set() }).groups;
const SECRET = "private words";
const secret = (fields: Partial<HomeChat> = {}, row = {}) =>
  chat("brief", fields, { title: SECRET, temporary: true, ...row });

describe("what may be saved of the home", () => {
  it("is all of it where no chat is temporary", () => {
    const home = homeOf([chat("a"), chat("b", {}, startedBy("a"))]);
    expect(savableHomeChats(home)).toBe(home);
  });

  it("holds nothing of a temporary chat, nor of what it says about its group", () => {
    const working = { status: "working", startedAt: "2026-10-15T01:00:00.000Z" } as const;
    const chats = [
      chat("host"),
      chat("one", {}, startedBy("host")),
      secret(working, startedBy("host")),
    ];
    const home = homeOf(chats);
    expect(groupsOf(home)[0]).toMatchObject({ working: 1, runningSince: working.startedAt });
    const saved = savableHomeChats(home);
    expect(groupsOf(saved)[0]).toMatchObject({ working: 0, runningSince: null });
    expect(groupsOf(saved)[0]!.chats).toHaveLength(2);
    expect(JSON.stringify([saved, [...saved.byKey], [...saved.lineageByKey]])).not.toMatch(
      /private words|brief/u,
    );
  });

  it("gives a group no title from one, and is no group without one", () => {
    const left = chat("one", {}, { ...startedBy("brief"), parentTitle: SECRET });
    const home = homeOf([secret(), left]);
    expect(groupsOf(home)[0]!.summary.title).toBe(SECRET);
    const saved = savableHomeChats(home);
    expect(groupsOf(saved)).toEqual([]);
    expect(saved.chats[0]!.row).toMatchObject({ lineage: null, parentTitle: null });
    expect(JSON.stringify(saved)).not.toMatch(/private words|brief/u);
  });

  it("keeps the group of chats further down, which starts with the first of them", () => {
    const below = startedBy("one");
    const lineage = { ...below.lineage!, rootThreadId: ThreadId.make("brief") };
    const home = homeOf([
      secret(),
      chat("one", {}, startedBy("brief")),
      chat("two", {}, { ...below, lineage }),
    ]);
    const saved = savableHomeChats(home);
    expect(groupsOf(saved).map(({ chats }) => chats.map(({ row }) => row.title))).toEqual([
      ["one", "two"],
    ]);
    expect(saved.chats[1]!.row.lineage).toMatchObject({ rootThreadId: "one" });
    expect(JSON.stringify([saved, [...saved.lineageByKey]])).not.toMatch(/private words|brief/u);
  });

  it("forgets that a chat of another machine was started by one, or wrote with one", () => {
    const home = homeOf([secret(), chat("far"), chat("friend")], {
      far: recorded({ startedBy: "brief" }),
      friend: recorded({ peers: ["brief", "far"] }),
    });
    const { threads } = savableHomeChats(home).workspace;
    expect(threads.map(({ workGroup }) => workGroup)).toEqual([
      {},
      { peers: [expect.objectContaining({ threadId: "far" })] },
    ]);
  });

  it("leaves out a worktree only it had", () => {
    const home = homeOf(
      [secret(), chat("one")],
      { brief: { worktreeId: "w1" }, one: { worktreeId: "w2" } },
      ["w1", "w2", "w3"],
    );
    expect(savableHomeChats(home).workspace.worktrees.map(({ id }) => id)).toEqual(["w2", "w3"]);
  });
});
