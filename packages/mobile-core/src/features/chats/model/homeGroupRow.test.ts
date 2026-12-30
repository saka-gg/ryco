import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import { homeChat as chat, homeGroupSource, recorded, startedBy, t } from "./homeChatFixture.ts";
import { groupHomeChats, type HomeGroup } from "./homeGroupModel.ts";
import {
  archiveQuestion,
  groupActions,
  groupFacts,
  groupNameForm,
  groupNameOf,
  groupNow,
  groupParts,
  groupSentence,
  groupWaiting,
  type GroupRowFacts,
} from "./homeGroupRow.ts";
import type { HomeChat } from "./homeListModel.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

const MINUTE = 60_000;
const NOW = new Date(2026, 9, 15, 14, 0).getTime();
const ago = (minutes: number) => NOW - minutes * MINUTE;
const iso = (minutes: number) => new Date(ago(minutes)).toISOString();
const DONE = { finished: true };
const LAPTOP = EnvironmentId.make("laptop");
const facts: GroupRowFacts = { t, nowMs: NOW, layout: "section", query: "" };

const child = (id: string, fields: Partial<HomeChat> = {}, row: Partial<InboxThreadRow> = {}) =>
  chat(id, { restedAt: ago(180), ...fields }, { ...startedBy("host"), ...row });
const groupOf = (
  chats: ReadonlyArray<HomeChat>,
  ...rest: [fields?: Parameters<typeof homeGroupSource>[1], away?: ReadonlySet<string>]
): HomeGroup => groupHomeChats(chats, homeGroupSource(chats, ...rest)).groups[0]!;
const working = (minutes: number) => ({
  status: "working" as const,
  startedAt: iso(minutes),
  changedAt: ago(1),
});
const line = (group: HomeGroup, given = facts) =>
  groupParts(group, given)
    .map(({ text }) => text)
    .join(" · ");

const busy = [
  chat("host", working(125)),
  child("asks", { status: "approval", changedAt: ago(4) }),
  child("a", working(5)),
  child("b", working(6)),
  child("c", {}, DONE),
  child("d", {}, DONE),
];

const together = () => true;

describe("a group's row", () => {
  it("counts what its chats do, without zeros", () => {
    expect(line(groupOf(busy))).toBe("ryco · 6 chats · 3 working · 2 done");
    expect(groupParts(groupOf(busy), facts)[0]).toMatchObject({ icon: "group" });
    const all = [...busy, child("e", { status: "failed", changedAt: ago(2) })];
    expect(line(groupOf(all))).toBe("ryco · 7 chats · 1 failed · 3 working · 2 done");
  });

  it("says when it last did something, once nothing runs", () => {
    const over = [chat("host", { restedAt: ago(190) }, DONE), child("a", {}, DONE)];
    expect(line(groupOf(over))).toBe("ryco · 2 chats · all done · 3 h ago");
    expect(groupNow(groupOf(over), t)).toBeNull();
  });

  it("leaves the project to its heading, and counts several", () => {
    expect(line(groupOf(busy), { ...facts, layout: "project" })).toBe(
      "6 chats · 3 working · 2 done",
    );
    const two = groupOf([...busy, child("site", { projectKey: "s", projectLabel: "site" })]);
    expect(line(two)).toMatch(/^2 projects · 7 chats/u);
  });

  it("says which chats nobody hears of", () => {
    const far = child("far", working(500), { environmentId: LAPTOP, nodeLabel: "Laptop" });
    const other = { ...far, row: { ...far.row, lineage: null } };
    const linked = recorded({ peers: ["host"] });
    const group = groupOf([chat("host"), child("a"), other], { far: linked }, new Set([LAPTOP]));
    expect(line(group)).toBe("ryco · 3 chats · 1 offline · 1 min ago");
    expect(groupNow(group, t)).toBeNull();
  });

  it("offers the chat that waits, or says how long it works", () => {
    const group = groupOf(busy);
    expect(groupWaiting(group, t)).toMatchObject({
      icon: "approval",
      label: "Approval",
      accessibilityLabel: "Open asks",
    });
    expect(groupNow(group, t)).toBeNull();
    const both = groupOf([...busy, child("later", { status: "question", changedAt: ago(1) })]);
    expect(groupWaiting(both, t)).toMatchObject({
      label: "2 waiting",
      chat: { row: { title: "asks" } },
    });
    const calm = groupOf(busy.filter(({ status }) => status !== "approval"));
    expect(groupNow(calm, t)).toMatchObject({ label: "", startedAt: iso(125), tone: "accent" });
    expect(groupWaiting(calm, t)).toBeNull();
  });

  it("says everything in one sentence", () => {
    const group = groupOf(busy, { host: recorded({ title: "Native iPhone app" }) });
    expect(groupSentence(group, facts)).toBe(
      "Group Native iPhone app. 1 needs approval, 3 working, 2 done. 6 chats. Project: ryco. Working for 2 hours 5 minutes",
    );
  });

  it("lists under a long press what the row leaves out", () => {
    expect(groupFacts(groupOf(busy), facts)).toEqual([
      { label: "State", value: "1 needs approval, 3 working, 2 done" },
      { label: "Project", value: "ryco" },
      { label: "Machine", value: "Studio" },
      { label: "Running for", value: "2 h 5 min" },
      { label: "Last activity", value: "1 min ago" },
    ]);
  });
});

describe("what a group offers", () => {
  const offered = (group: HomeGroup, takesTitle = true) =>
    groupActions(group, { t, nowMs: NOW, takesTitle: () => takesTitle });
  const ids = (group: HomeGroup) => offered(group).map(({ id }) => id);

  it("offers only what it can do now", () => {
    expect(offered(groupOf(busy))).toMatchObject([
      { id: "open-waiting", title: "Open “asks”", detail: "Waits for approval, 4 min" },
      { id: "rename", enabled: true },
      { id: "pin-group", detail: "Keeps the group at the top of Recent" },
      { id: "settle-finished", title: "Settle 2 finished chats", shortTitle: "Settle 2" },
      { id: "archive-finished", title: "Archive 2 finished chats…" },
    ]);
    expect(ids(groupOf([chat("host", working(1)), child("a", working(1))]))).toEqual([
      "rename",
      "pin-group",
    ]);
  });

  it("does not offer a pin that would take the first chat out", () => {
    const peers = recorded({ peers: ["a"] });
    expect(ids(groupOf([chat("a"), chat("b")], { b: peers }))).toEqual(["rename"]);
  });

  it("does not rename while the machine cannot keep a name", () => {
    expect(offered(groupOf(busy), false).find(({ id }) => id === "rename")!.enabled).toBe(false);
  });

  it("offers the default title after a rename", () => {
    const named = groupOf(busy, { host: recorded({ title: "Ours" }) });
    expect(ids(named)).toContain("default-title");
    expect(groupNameForm(named, t)).toMatchObject({
      name: "Ours",
      maxLength: 120,
      defaultLabel: "Use default title",
    });
    expect(groupNameForm(groupOf(busy), t).defaultLabel).toBeNull();
  });

  it("takes a typed name as one line of its length", () => {
    expect(groupNameOf("  Native\n iPhone\tapp ")).toBe("Native iPhone app");
    expect(groupNameOf("x".repeat(500))).toHaveLength(120);
    expect(groupNameOf(" \n ")).toBe("");
  });
});

describe("the question before archiving", () => {
  it("names what goes and what stays", () => {
    expect(archiveQuestion(groupOf(busy), t, together)).toMatchObject({
      title: "Archive 2 finished chats?",
      message:
        "“c” and “d” go to the archive. 3 that work and 1 that waits for you stay in the group. You can restore them under Archived.",
      confirmLabel: "Archive 2",
    });
  });

  it("names the one chat that is left", () => {
    const group = groupOf([chat("host", working(1)), child("a", {}, DONE), child("b", {}, DONE)]);
    expect(archiveQuestion(group, t, together)!.message).toBe(
      "“a” and “b” go to the archive. “host” stays as a chat of its own. You can restore them under Archived.",
    );
  });

  it("does not promise a group that goes with the chat that held it", () => {
    const { message } = archiveQuestion(groupOf(busy), t, () => false)!;
    expect(message).toContain(
      "3 that work and 1 that waits for you stay, but no longer as one group.",
    );
  });

  it("does not list a dozen names", () => {
    const many = [...busy, ...["e", "f", "g"].map((id) => child(id, {}, DONE))];
    expect(archiveQuestion(groupOf(many), t, together)!.message).toMatch(
      /^“c”, “d” and 3 more go/u,
    );
  });

  it("asks nothing when nothing can go", () => {
    expect(
      archiveQuestion(groupOf([chat("host"), child("a", working(1))]), t, together),
    ).toBeNull();
  });
});
