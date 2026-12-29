import { ThreadId, TurnId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import { homeChat, homeChatKey, t } from "./homeChatFixture.ts";
import {
  buildHomeSections,
  delegatedLine,
  homeItems,
  listedChats,
  nestHomeChats,
  oneLine,
  searchHomeChats,
  workOf,
  type HomeChat,
  type HomeItemsInput,
} from "./homeListModel.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

const keyOf = homeChatKey;
const chat = homeChat;
const delegated = (
  key: string,
  parent: string,
  fields: Partial<HomeChat> = {},
  row: Partial<InboxThreadRow> = {},
) =>
  chat(key, fields, {
    lineage: {
      parentThreadId: ThreadId.make(parent),
      rootThreadId: ThreadId.make(parent),
      relationship: "delegated",
    },
    ...row,
  });
const keys = (chats: ReadonlyArray<HomeChat>) => chats.map(({ row }) => row.title);
const sectionsOf = (chats: ReadonlyArray<HomeChat>) =>
  buildHomeSections(nestHomeChats(chats, new Map(chats.map(({ key, row }) => [key, row.lineage]))));
const list = (chats: ReadonlyArray<HomeChat>, input: Partial<HomeItemsInput> = {}) =>
  homeItems({
    sections: sectionsOf(chats),
    filter: "all",
    outside: 0,
    workingFolded: false,
    openShelves: new Set(),
    openHosts: new Set(),
    settledVisibleCount: 20,
    archivedCount: 0,
    t,
    ...input,
  });

describe("the order of the sections", () => {
  it("puts the longest wait first and plans last", () => {
    const { needsYou } = sectionsOf([
      chat("plan", { status: "plan", changedAt: 1 }),
      chat("new", { status: "approval", changedAt: 9 }),
      chat("old", { status: "question", changedAt: 5 }),
    ]);
    expect(keys(needsYou)).toEqual(["old", "new", "plan"]);
  });

  it("puts the newest work first, so the longest is last", () => {
    const { working } = sectionsOf([
      chat("long", { status: "working", startedAt: "2026-01-01T08:00:00Z" }),
      chat("new", { status: "working", startedAt: "2026-01-01T10:00:00Z" }),
    ]);
    expect(keys(working)).toEqual(["new", "long"]);
  });

  it("puts failures first in Recent, then pinned chats, then the newest", () => {
    const { recent } = sectionsOf([
      chat("newest", { restedAt: 9 }),
      chat("pinned", { restedAt: 1 }, { pinned: true }),
      chat("older", { restedAt: 5 }),
      chat("failed", { restedAt: 2, status: "failed" }),
    ]);
    expect(keys(recent)).toEqual(["failed", "pinned", "newest", "older"]);
  });

  it("asks for nothing the person put away", () => {
    const sections = sectionsOf([
      chat("snoozed", { status: "approval", shelf: "snoozed" }),
      chat("hidden", { status: "working", shelf: "hidden" }),
    ]);
    expect(listedChats(sections)).toEqual([]);
    expect(keys(sections.snoozed)).toEqual(["snoozed"]);
    expect(keys(sections.hidden)).toEqual(["hidden"]);
  });
});

describe("when the work of a chat began", () => {
  const at = (minute: number) => `2026-10-15T14:${String(minute).padStart(2, "0")}:00.000Z`;
  const turn = (state: "running" | "completed", fields = {}) => ({
    turnId: TurnId.make("one"),
    state,
    requestedAt: at(1),
    startedAt: at(2),
    completedAt: state === "running" ? null : at(5),
    assistantMessageId: null,
    ...fields,
  });
  const session = (fields = {}) =>
    ({
      orchestrationStatus: "running",
      activeTurnId: TurnId.make("one"),
      updatedAt: at(9),
      ...fields,
    }) as NonNullable<Parameters<typeof workOf>[0]["session"]>;
  const began = (thread: Partial<Parameters<typeof workOf>[0]>) =>
    workOf({ latestTurn: null, latestUserMessageAt: at(1), session: null, ...thread });

  it("is the turn's own start, or its request until it started", () => {
    expect(began({ latestTurn: turn("running") }).startedAt).toBe(at(2));
    expect(began({ latestTurn: turn("running", { startedAt: null }) }).startedAt).toBe(at(1));
  });

  it("stays the turn's start when the agent called it complete and goes on", () => {
    const latestTurn = turn("completed");
    expect(began({ latestTurn, session: session() }).startedAt).toBe(at(2));
    expect(began({ latestTurn, session: session({ activeTurnId: undefined }) }).startedAt).toBe(
      at(2),
    );
  });

  it("is the new message until the turn it began is known", () => {
    const next = session({ activeTurnId: TurnId.make("two") });
    const latestTurn = turn("completed");
    expect(began({ latestTurn, session: next, latestUserMessageAt: at(7) }).startedAt).toBe(at(7));
    // Nobody wrote: an agent woke itself, and its session says since when.
    expect(began({ latestTurn, session: next }).startedAt).toBe(at(9));
  });

  it("is the end of the turn for what goes on in the background", () => {
    expect(began({ latestTurn: turn("completed"), backgroundLiveness: "working" })).toEqual({
      startedAt: at(5),
      background: true,
    });
    expect(began({ latestTurn: turn("completed") })).toEqual({
      startedAt: null,
      background: false,
    });
  });
});

describe("delegated chats", () => {
  it("fold where that hides nothing, and stand alone where it would", () => {
    const sections = sectionsOf([
      chat("host", { status: "working" }),
      delegated("works", "host", { status: "working" }),
      delegated("done", "host"),
      delegated("asks", "host", { status: "question" }),
      delegated("failed", "host", { status: "failed" }),
      delegated("pinned", "host", {}, { pinned: true }),
      delegated("woke", "host", {}, { woke: true }),
      chat("rests"),
      delegated("busy", "rests", { status: "working" }),
    ]);
    expect(keys(sections.needsYou)).toEqual(["asks"]);
    expect(keys(sections.working).toSorted()).toEqual(["busy", "host"]);
    expect(keys(sections.recent)).toEqual(["failed", "pinned", "rests", "woke"]);
    const { children } = sections.working.find(({ row }) => row.title === "host")!;
    expect(keys(children).toSorted()).toEqual(["done", "works"]);
    expect(delegatedLine(children, t)).toBe("2 delegated · 1 working · 1 done");
  });

  it("fold with a parent that works only while it works", () => {
    const child = delegated("child", "host", { status: "working" });
    expect(sectionsOf([chat("host", { status: "working" }), child]).working).toHaveLength(1);
    expect(sectionsOf([chat("host"), child]).working).toHaveLength(1);
    expect(keys(sectionsOf([chat("host"), child]).working)).toEqual(["child"]);
  });
});

describe("the list", () => {
  const kinds = (items: ReturnType<typeof list>) =>
    items.map((item) =>
      item.kind === "chat" ? `chat ${item.chat.row.title}` : `${item.kind} ${item.key}`,
    );

  it("keeps the ends of a card and of a run of rows", () => {
    const items = list([
      chat("a", { status: "approval" }),
      chat("b", { status: "plan" }),
      chat("c"),
      chat("d"),
    ]);
    expect(
      items.flatMap((item) => (item.kind === "chat" ? [[item.chat.row.title, item.place]] : [])),
    ).toEqual([
      ["a", { card: true, first: true, last: false }],
      ["b", { card: true, first: false, last: true }],
      ["c", { card: false, first: true, last: false }],
      ["d", { card: false, first: false, last: true }],
    ]);
  });

  it("says that more wait outside the filter, also when none does inside", () => {
    expect(kinds(list([], { filter: "needs-you", outside: 2 }))).toEqual(["outside outside"]);
    expect(kinds(list([], { filter: "needs-you" }))).toEqual(["note note"]);
    expect(kinds(list([chat("a")], { outside: 1 })).slice(0, 2)).toEqual([
      "heading section:needs-you",
      "outside outside",
    ]);
  });

  it("folds Working to its heading", () => {
    const chats = [
      chat("new", { status: "working", startedAt: "2026-01-01T10:00:00Z" }),
      chat("long", { status: "working", startedAt: "2026-01-01T08:00:00Z" }),
    ];
    const [heading, next] = list(chats, { workingFolded: true });
    expect(heading).toMatchObject({ count: 2, expanded: false });
    expect(next).toMatchObject({ kind: "heading", title: "Recent" });
    // The chip lists them whatever is folded.
    expect(list(chats, { workingFolded: true, filter: "working" })).toHaveLength(2);
  });

  it("groups by project where the first chat of each stands", () => {
    const items = list(
      [
        chat("old", { projectKey: "a", projectLabel: "alpha", restedAt: 1 }),
        chat("new", { projectKey: "b", projectLabel: "beta", restedAt: 9 }),
        chat("asks", { projectKey: "a", projectLabel: "alpha", status: "approval" }),
        chat("free", { projectKey: "no", projectLabel: "No project" }, { isChat: true }),
      ],
      { filter: "by-project" },
    );
    expect(kinds(items)).toEqual([
      "heading project:a",
      "chat asks",
      "chat old",
      "heading project:b",
      "chat new",
      "heading project:no",
      "chat free",
      "add-project add-project",
    ]);
    expect(items[0]).toMatchObject({ count: 2, project: { key: keyOf("asks") } });
    expect(items[5]).toMatchObject({ project: null });
  });

  it("lists finished chats under Done, with the ones that failed left out", () => {
    const items = list(
      [chat("done"), chat("failed", { status: "failed" }), chat("over", { shelf: "settled" })],
      { filter: "done", archivedCount: 3 },
    );
    expect(kinds(items)).toEqual(["chat done", "chat over", "archived archived"]);
  });
});

describe("the search", () => {
  it("looks everywhere, in the order of the list", () => {
    const sections = buildHomeSections([
      chat("done", { branch: "fix/Login" }),
      chat("put away", { shelf: "settled", projectLabel: "login-page" }),
      chat("Login asks", { status: "approval" }),
      chat("other"),
    ]);
    const found = searchHomeChats(sections, " login ");
    expect(found.count).toBe(3);
    expect(keys(found.chats)).toEqual(["Login asks", "done", "put away"]);
  });
});

it("writes a text on one line", () => {
  expect(oneLine(" a\n\n  b ")).toBe("a b");
  expect(oneLine("x".repeat(500))).toHaveLength(160);
});
