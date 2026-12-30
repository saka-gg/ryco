import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import {
  homeChat as chat,
  homeChatKey as keyOf,
  homeGroupSource,
  homeList as list,
  recorded,
  startedBy,
  type HomeListOptions,
} from "./homeChatFixture.ts";
import {
  archivableChats,
  chatKeyOf,
  groupHomeChats,
  isGroupOpen,
  listedGroupId,
  renameTargets,
  searchHomeGroups,
  settleableChats,
  type HomeGroupChoice,
} from "./homeGroupModel.ts";
import { chatsIn, type HomeChat } from "./homeListModel.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

const DONE = { finished: true };
const LAPTOP = EnvironmentId.make("laptop");
const at = (minute: number) => `2026-10-15T14:${String(minute).padStart(2, "0")}:00.000Z`;
const child = (
  id: string,
  fields: Partial<HomeChat> = {},
  row: Partial<InboxThreadRow> = {},
  parent = "host",
) => chat(id, fields, { ...startedBy(parent), ...row });
const groupsOf = (
  chats: ReadonlyArray<HomeChat>,
  ...rest: [fields?: Parameters<typeof homeGroupSource>[1], away?: ReadonlySet<string>]
) => groupHomeChats(chats, homeGroupSource(chats, ...rest));
const groupOf = (...given: Parameters<typeof groupsOf>) => groupsOf(...given).groups[0]!;
const titles = (chats: ReadonlyArray<HomeChat>) => chats.map(({ row }) => row.title);
const choice = (fields: Partial<HomeGroupChoice> = {}): HomeGroupChoice => ({
  open: true,
  done: false,
  showsAll: false,
  ...fields,
});
const opened = (id: string, fields: Partial<HomeGroupChoice> = {}) =>
  new Map([[`group:${keyOf(id)}`, choice(fields)]]);
/** The list as it is read: groups in brackets, what stands in one indented. */
const read = (chats: ReadonlyArray<HomeChat>, options: HomeListOptions = {}) =>
  list(chats, options).map((item) => {
    switch (item.kind) {
      case "chat":
        return `${item.nested ? "  " : ""}${item.chat.row.title}`;
      case "group":
        return `[${titles(item.group.chats).join(" ")}]`;
      case "group-end":
        return `  +${item.remaining}`;
      case "heading":
        return item.count === null ? item.title : `${item.title} ${item.count}`;
      case "working":
      case "shelf":
        return `${item.key} ${item.count}`;
      default:
        return item.key;
    }
  });

describe("what a group says of its chats", () => {
  const chats = [
    chat("host", { status: "working", startedAt: at(20) }),
    child("asks", { status: "question", changedAt: 5 }),
    child("waits longer", { status: "approval", changedAt: 1 }),
    child("works", { status: "working", startedAt: at(10) }),
    child("far", { status: "working", startedAt: at(1) }, { environmentId: LAPTOP, lineage: null }),
    child("failed", { status: "failed" }),
    child("done", {}, DONE),
  ];
  const fields = {
    far: recorded({ peers: ["host"] }),
  };

  it("counts every chat once, by what it does", () => {
    expect(groupOf(chats, fields)).toMatchObject({
      working: 3,
      offline: 0,
      failed: 1,
      done: 1,
      runningSince: at(1),
      hasCoordinator: true,
    });
  });

  it("does not know what a chat does whose machine is away, nor for how long", () => {
    const group = groupOf(chats, fields, new Set([LAPTOP]));
    expect(group).toMatchObject({ working: 2, offline: 1, runningSince: at(10) });
  });

  it("names the longest wait first", () => {
    expect(titles(groupOf(chats, fields).waiting)).toEqual(["waits longer", "asks"]);
  });

  it("has no coordinator where nobody started anybody", () => {
    const peers = recorded({ peers: ["a"] });
    const group = groupOf([chat("a"), chat("b")], { b: peers });
    expect(group.hasCoordinator).toBe(false);
  });
});

describe("where a group stands", () => {
  const working = { status: "working", startedAt: at(1) } as const;

  it("works while one of its chats does, and rests otherwise", () => {
    expect(
      read([
        chat("host"),
        child("works", working),
        chat("alone", { status: "working", startedAt: at(9) }),
        chat("rests", { restedAt: 5 }),
        chat("other", { restedAt: 9 }),
        child("both", { restedAt: 1 }, {}, "other"),
      ]),
    ).toEqual(["section:working 2", "alone", "[host works]", "Recent", "[other both]", "rests"]);
  });

  it("orders Recent by what waits, what failed, what is pinned, and the newest", () => {
    const pair = (id: string, fields: Partial<HomeChat>, row: Partial<InboxThreadRow> = {}) => [
      chat(id, fields, row),
      child(`${id}-2`, {}, {}, id),
    ];
    expect(
      read([
        ...pair("new", { restedAt: 99 }),
        ...pair("pin", { restedAt: 1 }, { pinned: true }),
        ...pair("fail", { status: "failed" }),
        ...pair("wait", { status: "approval" }),
      ]).filter((line) => line.startsWith("[")),
    ).toEqual(["[wait wait-2]", "[fail fail-2]", "[pin pin-2]", "[new new-2]"]);
  });

  it("goes to the Settled shelf only with its last chat", () => {
    const settled = { shelf: "settled" } as const;
    const put = { attentionState: "settled" } as const;
    const last = chat("host", settled, put);
    const options = { openShelves: new Set(["settled"] as const) };
    expect(read([last, child("one", {})], options)).toEqual(["Recent", "[host one]"]);
    expect(read([last, child("one", settled, put)], options)).toEqual([
      "Recent",
      "note",
      "section:settled 2",
      "[host one]",
    ]);
  });

  it("is a plain chat once one is left of it", () => {
    expect(read([child("one")])).toEqual(["Recent", "one"]);
    expect(
      read([chat("host"), child("one", { shelf: "snoozed" }, { attentionState: "snoozed" })]),
    ).toEqual(["Recent", "host", "section:snoozed 1"]);
  });

  it("lists its waiting chats under Needs you as well", () => {
    const chats = [chat("host"), child("asks", { status: "approval" })];
    const items = list(chats, { choices: opened("host") });
    expect(read(chats, { choices: opened("host") })).toEqual([
      "Needs you",
      "asks",
      "Recent",
      "[host asks]",
      "  host",
      "  asks",
    ]);
    // Two rows of one chat are two rows.
    expect(new Set(items.map(({ key }) => key)).size).toBe(items.length);
  });

  it("names a chat's group where the chips list it on its own", () => {
    const chats = [chat("host", working), child("works", working)];
    const items = list(chats, { filter: "working" });
    expect(items).toHaveLength(2);
    expect(items).toMatchObject([
      { kind: "chat", namesGroup: true },
      { kind: "chat", namesGroup: true, group: { key: keyOf("host") } },
    ]);
  });

  it("groups a project's own chats, waiting ones first, and counts them all", () => {
    const site = { projectKey: "site", projectLabel: "site" };
    const chats = [
      chat("host"),
      child("one", {}),
      child("site one", site),
      chat("site host", site),
      child("site two", { ...site, status: "approval" }, {}, "site host"),
    ];
    expect(read(chats, { filter: "by-project" })).toEqual([
      "site 3",
      "[site host site two]",
      "site one",
      "ryco 2",
      "[host one]",
      "add-project",
    ]);
  });
});

describe("an open group", () => {
  const long = (finished: number, unfinished: number) => [
    chat("host", { status: "working" }),
    ...Array.from({ length: unfinished }, (_, index) => child(`w${index}`, { status: "working" })),
    ...Array.from({ length: finished }, (_, index) => child(`d${index}`, {}, DONE)),
  ];
  const rowsOf = (chats: ReadonlyArray<HomeChat>, fields: Partial<HomeGroupChoice> = {}) =>
    read(chats, { choices: opened("host", fields) }).filter((line) => line.startsWith("  "));

  it("leaves out finished chats beyond ten, but never one", () => {
    expect(rowsOf(long(10, 0))).toHaveLength(11);
    expect(rowsOf(long(10, 0)).at(-1)).toBe("  d9");
    expect(rowsOf(long(20, 4))).toHaveLength(11);
    expect(rowsOf(long(20, 4)).at(-1)).toBe("  +15");
  });

  it("shows every chat that is not finished, and the rest when asked", () => {
    expect(rowsOf(long(3, 14)).at(-1)).toBe("  +3");
    expect(rowsOf(long(20, 4), { showsAll: true })).toHaveLength(26);
    expect(rowsOf(long(20, 4), { showsAll: true }).at(-1)).toBe("  +0");
  });

  it("stays as chosen until the group finishes or goes on", () => {
    const works = groupOf([chat("host"), child("one", { status: "working" })]);
    const over = groupOf([chat("host", {}, DONE), child("one", {}, DONE)]);
    expect(isGroupOpen(works, undefined)).toBe(false);
    expect(isGroupOpen(works, choice())).toBe(true);
    expect(isGroupOpen(over, choice())).toBe(false);
    expect(isGroupOpen(over, choice({ done: true }))).toBe(true);
  });

  it("is told from a chat by the id of its row", () => {
    expect(chatKeyOf(listedGroupId(groupOf([chat("host"), child("one")])))).toBe(keyOf("host"));
    expect(chatKeyOf(`member:${keyOf("one")}`)).toBe(keyOf("one"));
    expect(chatKeyOf(keyOf("one"))).toBe(keyOf("one"));
  });
});

it("finds groups by their name, and lists none before anything is typed", () => {
  const groups = groupsOf([chat("host"), child("one")], {
    host: recorded({ title: "Native iPhone app" }),
  });
  expect(searchHomeGroups(groups, " IPHONE ")).toHaveLength(1);
  // A chat's own title is the search for chats.
  expect(searchHomeGroups(groups, "host")).toEqual([]);
  expect(searchHomeGroups(groups, " ")).toEqual([]);
});

describe("what can be done with a group", () => {
  it("puts a new name where the shown one is", () => {
    const chats = [chat("host"), child("one"), chat("two")];
    const writes = { peers: ["host"] };
    const plain = groupOf(chats, { two: recorded(writes) });
    expect(renameTargets(plain)).toMatchObject({ rename: { key: keyOf("host") }, restore: [] });
    const named = renameTargets(groupOf(chats, { two: recorded({ ...writes, title: "Ours" }) }));
    expect(named.rename.key).toBe(keyOf("two"));
    expect(titles(named.restore)).toEqual(["two"]);
  });

  it("settles and archives finished chats, and leaves a temporary one alone", () => {
    const group = groupOf([
      chat("host", { status: "working" }),
      child("done", {}, DONE),
      child("brief", {}, { ...DONE, temporary: true }),
      child("settled", { shelf: "settled" }, { ...DONE, attentionState: "settled" }),
      child("far", {}, { ...DONE, mutationEnabled: false, canArchive: false }),
      child("works", { status: "working" }),
    ]);
    expect(titles(settleableChats(group))).toEqual(["done"]);
    expect(titles(archivableChats(group))).toEqual(["done", "settled"]);
  });

  it("archives the coordinator only with all the others", () => {
    const host = chat("host", {}, DONE);
    expect(titles(archivableChats(groupOf([host, child("one", {}, DONE)])))).toEqual([
      "host",
      "one",
    ]);
    const stays = groupOf([host, child("one", {}, DONE), child("two", { status: "working" })]);
    expect(titles(archivableChats(stays))).toEqual(["one"]);
  });
});

it("counts chats, never groups", () => {
  const group = groupOf([chat("host"), child("one"), child("two")]);
  expect(chatsIn([group, chat("alone")])).toBe(4);
});
