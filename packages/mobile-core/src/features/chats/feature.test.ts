import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import {
  LAPTOP,
  minutesAgo,
  NOW,
  project,
  rowId,
  running,
  startChatsHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import type { chatsContract } from "./contract.ts";
import { clockTime } from "./model/homeWords.ts";

type ActionResult = (typeof chatsContract)["commands"]["runAction"]["result"]["Type"];

let host: Awaited<ReturnType<typeof startChatsHost>>;
const settled = { settledOverride: "settled", settledAt: minutesAgo(20) };
const lineage = {
  lineage: { parentThreadId: "host", rootThreadId: "host", relationship: "delegated" },
};

type List = ReturnType<typeof openList>;
const openList = () => host.open("list", {});
/** The list as a reader would see it: the lines that fold and title it, and the chats' ids. */
const lines = (list: List) =>
  list.read().lists.rows.map(({ content }) => {
    switch (content.kind) {
      case "section":
        return content.count === null ? content.title : `${content.title} · ${content.count}`;
      case "working":
      case "shelf":
        return `${content.expanded ? "v" : ">"} ${content.accessibilityLabel}`;
      case "chat":
        return `${content.nested ? "  " : ""}${content.threadId}`;
      case "group":
        return `[${content.title}] ${content.parts.map(({ text }) => text).join(" · ")}`;
      case "group-more":
        return `  ${content.moreLabel ?? content.closeLabel}`;
      case "delegated":
        return content.summary;
      case "note":
        return content.text;
      case "outside":
      case "show-more":
      case "archived":
      case "add-project":
        return content.label;
    }
  });
const chat = (list: List, id: string) => {
  const content = list.read().lists.rows.find((row) => row.id === rowId(id))?.content;
  if (content?.kind !== "chat") throw new Error(`${id} is not listed.`);
  return content;
};
const group = (list: List, id: string) => {
  const content = list.read().lists.rows.find((row) => row.id === groupId(id))?.content;
  if (content?.kind !== "group") throw new Error(`The group of ${id} is not listed.`);
  return content;
};
const groupId = (id: string) => `group:${rowId(id)}`;
/** What a chat's second line says, as it is read. */
const partsOf = (list: List, id: string) => chat(list, id).parts.map((part) => part.text);
const chips = (list: List) =>
  Object.fromEntries(list.read().state.chips.map(({ filter, count }) => [filter, count]));
const actionsOf = (list: List, id: string) =>
  list.read().state.actionSets.find((set) => set.id === chat(list, id).actionsId)!;
const act = async (id: string, actionId: string) =>
  (await host.run("runAction", { rowId: rowId(id), actionId })).value;
const actOnGroup = async (id: string, actionId: string) =>
  (await host.run("runAction", { rowId: groupId(id), actionId })).value as ActionResult;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  host = await startChatsHost();
});
afterEach(() => {
  host.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the list", () => {
  beforeEach(() => host.addMachine(STUDIO, "Studio"));

  it("groups chats by what they need", () => {
    host.sync([
      thread("idle"),
      thread("asks", { hasPendingApprovals: true }),
      thread("works", running("works")),
      thread("over", settled),
      thread("later", { snoozedUntil: minutesAgo(-90), snoozedAt: minutesAgo(5) }),
      thread("away", { hiddenAt: minutesAgo(1) }),
      thread("gone", { archivedAt: minutesAgo(1) }),
    ]);
    const list = openList();
    expect(lines(list)).toEqual([
      "Needs you",
      "asks",
      "v Working, 1 chat",
      "works",
      "Recent",
      "idle",
      "> Snoozed, 1 chat",
      "> Settled, 1 chat",
      "> Hidden, 1 chat",
      "Archived 1",
    ]);
    const { state } = list.read();
    expect(state).toMatchObject({ emptyState: null, line: null });
    expect(state.chips.map(({ label, count }) => [label, count])).toEqual([
      ["All", null],
      ["Needs you", 1],
      ["Working", 1],
      ["Done", null],
      ["By project", null],
    ]);
    expect(state.machineControl).toMatchObject({ title: "Studio", detail: "Online", warns: false });
    expect(state.machinePicker).toMatchObject({
      all: null,
      machines: [{ id: STUDIO, label: "Studio", state: "online" }],
      retryLabel: null,
    });
  });

  it("says what a row shows, and everything in one sentence", () => {
    host.sync([
      thread("asks", { hasPendingApprovals: true, title: "Fix login", branch: "feature/login" }),
      thread("works", running("works")),
      thread("idle"),
    ]);
    const list = openList();
    expect(chat(list, "asks")).toMatchObject({
      title: "Fix login",
      now: { icon: "approval", label: "Approval", tone: "warning", waited: "5 min" },
    });
    // The branch and the machine are left to the sentence and the long press.
    expect(partsOf(list, "asks")[0]).toBe("ryco");
    expect(chat(list, "asks").accessibilityLabel).toBe(
      "Fix login. Approval, waiting 5 minutes. Request loading. Project: ryco. Branch: feature/login. Machine: Studio. Agent: Codex",
    );
    expect(chat(list, "works").now).toMatchObject({ label: "", startedAt: minutesAgo(1) });
    expect(chat(list, "idle").now).toBeNull();
    expect(partsOf(list, "idle")).toEqual(["ryco", "5 min ago"]);
  });

  it("counts every chat, also those that stand in a group", async () => {
    const parents = ["one", "two", "three"];
    host.sync([
      thread("alone", running("alone")),
      ...parents.flatMap((parent, index) => [
        thread(parent, running(parent)),
        ...Array.from({ length: index + 1 }, (_, child) =>
          thread(`${parent}-${child}`, {
            lineage: { parentThreadId: parent, rootThreadId: parent, relationship: "delegated" },
            ...(child === 1 ? { hasPendingApprovals: true } : running(`${parent}-${child}`)),
          }),
        ),
      ]),
    ]);
    const list = openList();
    const ofKind = (kind: string) =>
      list.read().lists.rows.filter(({ content }) => content.kind === kind).length;
    const heading = () =>
      list
        .read()
        .lists.rows.flatMap(({ content }) =>
          content.kind === "working" ? [content.count] : [],
        )[0];
    // Ten chats, eight of which work. Two of them wait, and nine stand in the three groups.
    expect(chips(list)).toMatchObject({ "needs-you": 2, working: 8 });
    expect([heading(), ofKind("group"), ofKind("chat")]).toEqual([8, 3, 3]);
    expect(list.read().state.projectMenu.choices).toMatchObject([
      { title: "All projects", count: null },
      { title: "ryco", count: 10 },
    ]);
    // Open or closed, the numbers stay.
    for (const parent of parents) await host.run("toggleWorkGroup", { rowId: groupId(parent) });
    expect([heading(), ofKind("chat")]).toEqual([8, 3 + 9]);
    expect(chips(list)).toMatchObject({ "needs-you": 2, working: 8 });
    // A chip lists what it counts, each chat on a row of its own that names its group.
    await host.run("selectFilter", { filter: "working" });
    expect([ofKind("chat"), ofKind("group")]).toEqual([8, 0]);
    expect(partsOf(list, "two-0")).toEqual(["ryco", "Chat two"]);
    await host.run("selectFilter", { filter: "needs-you" });
    expect(ofKind("chat")).toBe(2);
    await host.run("selectFilter", { filter: "by-project" });
    expect(lines(list)[0]).toBe("ryco · 10");
  });

  it("filters, and unfolds shelves and what a snoozed chat delegated", async () => {
    const later = { snoozedUntil: minutesAgo(-90), snoozedAt: minutesAgo(5) };
    host.sync([
      thread("host", later),
      thread("child", { ...lineage, ...later }),
      thread("over", settled),
      thread("rests"),
    ]);
    const list = openList();
    const folded = ["Recent", "rests", "> Snoozed, 2 chats", "> Settled, 1 chat"];
    expect(lines(list)).toEqual(folded);
    await host.run("toggleShelf", { shelf: "snoozed" });
    await host.run("toggleGroup", { hostId: rowId("host") });
    await host.run("toggleShelf", { shelf: "settled" });
    expect(lines(list)).toEqual([
      "Recent",
      "rests",
      "v Snoozed, 2 chats",
      "host",
      "1 delegated · 1 done",
      "  child",
      "v Settled, 1 chat",
      "over",
    ]);

    const { listKey } = list.read().state;
    await host.run("selectFilter", { filter: "done" });
    expect(lines(list)).toEqual(["rests", "over", "> Snoozed, 2 chats"]);
    expect(list.read().state.listKey).not.toBe(listKey);
    await host.run("selectFilter", { filter: "needs-you" });
    expect(lines(list)).toEqual(["Nothing waits for you."]);
    await host.run("selectFilter", { filter: "all" });
    // A list opened again starts folded.
    expect(lines(list)).toEqual(folded);
  });

  it("folds Working to one line that says the longest", async () => {
    host.sync([thread("a", running("a")), thread("b", running("b")), thread("c")]);
    const list = openList();
    await host.run("toggleWorking");
    await eventually(() => expect(lines(list)).toEqual(["> Working, 2 chats", "Recent", "c"]));
    expect(list.read().lists.rows[0]!.content).toMatchObject({
      count: 2,
      longestStartedAt: minutesAgo(1),
    });
    // The chip shows its chats whatever is folded.
    await host.run("selectFilter", { filter: "working" });
    expect(lines(list)).toEqual(["a", "b"]);
  });

  it("leaves out of the longest what a machine that is away last said", async () => {
    host.addMachine(LAPTOP, "Laptop");
    host.sync([thread("a", running("a"))]);
    const old = running("b");
    host.sync(
      [thread("b", { ...old, latestTurn: { ...old.latestTurn, startedAt: minutesAgo(90) } })],
      { environmentId: LAPTOP },
    );
    const list = openList();
    const heading = () => list.read().lists.rows[0]!.content;
    expect(heading()).toMatchObject({ kind: "working", longestStartedAt: minutesAgo(90) });
    host.goOffline(LAPTOP);
    await eventually(() => expect(heading()).toMatchObject({ longestStartedAt: minutesAgo(1) }));
  });

  it("finds a chat by title, project and branch", async () => {
    host.sync([
      thread("a", { title: "Fix the login", branch: "fix/oauth" }),
      thread("b", { title: "Tidy up", ...settled }),
      thread("c", { title: "Old", archivedAt: minutesAgo(1) }),
    ]);
    const search = (query: string) => host.open("search", { query }).read();
    const found = (query: string) => search(query).lists.rows.map((row) => row.id);
    expect(search("").state.heading).toBe("Titles, projects and branches");
    expect(found("")).toEqual([rowId("a"), rowId("b")]);
    expect(found("LOGIN")).toEqual([rowId("a")]);
    expect(found("ryco")).toHaveLength(2);
    expect(search("oauth").state.heading).toBe("1 chat");
    expect(search("oauth").lists.rows[0]!.content).toMatchObject({
      titleHit: null,
      parts: [
        { text: "ryco", hit: null },
        { text: "5 min ago" },
        { text: "fix/oauth", hit: "oauth" },
      ],
    });
    expect(search("login").lists.rows[0]!.content).toMatchObject({ titleHit: "login" });
    // Its actions work from there too.
    expect(await act("b", "copy-id")).toMatchObject({ outcome: { kind: "copy", text: "b" } });
  });

  it("says under a long press what the row leaves out", async () => {
    host.sync([thread("a", { title: "Fix login", branch: "fix/login" })]);
    const { value } = await host.run("details", { rowId: rowId("a") });
    expect(value).toMatchObject({
      details: {
        title: "Fix login",
        facts: [
          { label: "State", value: "Done" },
          { label: "Project", value: "ryco" },
          { label: "Branch", value: "fix/login" },
          { label: "Machine", value: "Studio" },
          { label: "Agent", value: "Codex" },
        ],
        actions: [{ id: "pin" }, { id: "tomorrow" }, { id: "settle" }, { id: "hide" }, {}, {}],
      },
    });
    expect((await host.run("details", { rowId: "gone" })).value).toEqual({ details: null });
  });

  it("tells the tab how many wait, whatever the list is narrowed to", async () => {
    host.addMachine(LAPTOP, "Laptop");
    host.sync([thread("a", { hasPendingApprovals: true })]);
    host.sync([thread("b", { hasPendingUserInput: true })], { environmentId: LAPTOP });
    const list = openList();
    const waiting = host.open("waiting", {});
    await host.run("selectMachine", { machineId: LAPTOP });
    expect(waiting.read().state).toEqual({ count: 2, accessibilityLabel: "2 chats need you" });
    expect(chips(list)["needs-you"]).toBe(1);
    expect(lines(list)).toEqual([
      "Needs you",
      "b",
      "1 more waits outside this filter",
      "Recent",
      "Nothing recent.",
    ]);
    await host.run("clearScope");
    expect(chips(list)["needs-you"]).toBe(2);
    expect(list.read().state.selectedMachineId).toBeNull();
  });

  it("groups chats across machines, and says so in the sentence", async () => {
    host.addMachine(LAPTOP, "Laptop");
    host.sync([thread("host"), thread("waits", { ...lineage, hasPendingApprovals: true })]);
    const startedBy = { environmentId: STUDIO, threadId: "host", nodeLabel: "Studio" };
    host.sync([thread("remote", { workGroup: { startedBy } })], { environmentId: LAPTOP });
    const list = openList();
    expect(lines(list)).toEqual([
      "Needs you",
      "waits",
      "Recent",
      "[Chat host] ryco · 3 chats · 2 done · 5 min ago",
    ]);
    expect(chat(list, "waits")).toMatchObject({
      parts: [{ text: "ryco", icon: "group" }, {}],
      accessibilityLabel: expect.stringContaining("In group Chat host"),
    });
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    const remote = list
      .read()
      .lists.rows.find((row) => row.id === `member:${rowId("remote", LAPTOP)}`);
    expect(remote?.content).toMatchObject({ parts: [{ text: "Laptop" }], member: true });
  });

  it("names a temporary chat, and hides it everywhere while the screen is shared", async () => {
    const rule = { afterMinutes: 60, onClose: false, onSettle: false };
    const temporary = { rule, since: minutesAgo(5) };
    host.sync([thread("idle"), thread("brief", { temporary, hasPendingApprovals: true })]);
    const list = openList();
    const waiting = host.open("waiting", {});
    const found = host.open("search", { query: "brief" });
    expect(chat(list, "brief").accessibilityLabel).toContain("Temporary chat");
    expect(found.read().lists.rows).toHaveLength(1);
    host.core.settings.sharingMode.setCaptured(true);
    await eventually(() => expect(lines(list)).toEqual(["Recent", "idle"]));
    expect(waiting.read().state.count).toBe(0);
    expect(found.read().lists.rows).toHaveLength(0);
  });

  it("shows settled chats a page at a time", async () => {
    host.sync(Array.from({ length: 45 }, (_, index) => thread(`t${index}`, settled)));
    const list = openList();
    await host.run("selectFilter", { filter: "done" });
    const first = lines(list);
    expect(first.at(-1)).toMatch(/^Show /u);
    await host.run("showMore");
    expect(lines(list).length).toBeGreaterThan(first.length);
  });

  it("scopes to a machine and to a project", async () => {
    host.addMachine(LAPTOP, "Laptop");
    host.sync([thread("a"), thread("b", { projectId: "site" })], {
      projects: [project("ryco", "ryco"), project("site", "site")],
    });
    host.sync([thread("c")], { environmentId: LAPTOP });
    const list = openList();
    await host.run("selectMachine", { machineId: STUDIO });
    expect(lines(list)).toHaveLength(3);
    const { choices } = list.read().state.projectMenu;
    expect(choices.map((choice) => choice.title).toSorted()).toEqual([
      "All projects",
      "ryco",
      "site",
    ]);
    await host.run("selectProject", {
      projectId: choices.find((choice) => choice.title === "site")!.id,
    });
    expect(lines(list)).toEqual(["Recent", "b"]);
    // The project stays while the machine changes: its chip says so, and drops it.
    await host.run("selectMachine", { machineId: LAPTOP });
    expect(lines(list)).toEqual(["Recent", "Nothing recent."]);
    expect(list.read().state).toMatchObject({
      projectChip: { label: "site" },
      projectMenu: { choices: [{ id: null }, { title: "site", count: 0 }, { title: "ryco" }] },
    });
    await host.run("selectProject", { projectId: null });
    expect(lines(list)).toEqual(["Recent", "c"]);
  });

  it("lists the chats by project", async () => {
    host.sync([thread("a"), thread("b"), thread("c", { projectId: "site" })], {
      projects: [project("ryco", "ryco"), project("site", "site")],
    });
    const list = openList();
    await host.run("selectFilter", { filter: "by-project" });
    expect(lines(list)).toEqual(["ryco · 2", "a", "b", "site · 1", "c", "Add project"]);
    expect(list.read().lists.rows[0]!.content).toMatchObject({
      project: { environmentId: STUDIO, projectId: "ryco", revision: null, readable: true },
    });
    // The heading says the project.
    expect(partsOf(list, "a")).toEqual(["5 min ago"]);
  });

  it("tells a list on its way from an empty one", () => {
    const list = openList();
    expect(list.read().state).toMatchObject({ loading: true, emptyState: null });
  });

  it("offers to add a project where there is none", () => {
    host.sync([], { projects: [] });
    expect(openList().read().state).toMatchObject({
      loading: false,
      chips: [],
      emptyState: { action: "add-project" },
    });
  });

  it("offers a chat where there is none", () => {
    host.sync([thread("gone", { archivedAt: minutesAgo(1) })]);
    const list = openList();
    expect(list.read().state).toMatchObject({ chips: [], emptyState: { action: "new-chat" } });
    expect(lines(list)).toEqual(["Archived 1"]);
  });

  it("does not say that a machine it never reached is empty", async () => {
    host.sync([], { projects: [] });
    const list = openList();
    host.goOffline(STUDIO);
    await eventually(() =>
      expect(list.read().state).toMatchObject({
        loading: false,
        emptyState: { action: "retry", title: "Your machine is offline" },
      }),
    );
  });

  it("shows all chats again when the chosen project is gone", async () => {
    host.sync([thread("a"), thread("b", { projectId: "site" })], {
      projects: [project("ryco", "ryco"), project("site", "site")],
    });
    const list = openList();
    const { choices } = list.read().state.projectMenu;
    await host.run("selectProject", {
      projectId: choices.find(({ title }) => title === "site")!.id,
    });
    expect(lines(list)).toEqual(["Recent", "b"]);
    host.sync([thread("a")], { projects: [project("ryco", "ryco")] });
    await eventually(() => expect(lines(list)).toEqual(["Recent", "a"]));
    expect(list.read().state).toMatchObject({ projectChip: null, selectedProjectId: null });
  });

  it("keeps the last list of a machine that went away, read only", async () => {
    host.sync([thread("a", running("a"))]);
    const list = openList();
    expect(chat(list, "a").now).toMatchObject({ startedAt: minutesAgo(1) });
    host.goOffline(STUDIO);
    await eventually(() =>
      expect(list.read().state.line).toEqual({
        icon: "disconnected",
        strong: "Studio",
        text: "offline",
        action: "retry",
        actionLabel: "Try again",
      }),
    );
    expect(list.read().state.machineControl).toMatchObject({ detail: "Offline", warns: true });
    // Nobody knows whether it still works, so its time does not run on.
    expect(chat(list, "a").now).toMatchObject({
      label: "5 min ago",
      tone: "plain",
      startedAt: null,
    });
    expect(actionsOf(list, "a")).toMatchObject({
      archive: null,
      snooze: null,
      snoozeTimes: [],
      pin: { id: "pin", enabled: true },
    });
    expect(await act("a", "archive")).toMatchObject({ outcome: { kind: "failed" } });
    expect(host.commands()).toEqual([]);
  });

  it("asks the Hub session of a machine reached through the Hub, whatever its row offers", async () => {
    host.sync([thread("a")]);
    host.setConnected(STUDIO, true, "owner", "hub-hosted");
    // The live shell's row offers it, but no Hub session stands behind the connection.
    expect(await act("a", "archive")).toMatchObject({
      outcome: { kind: "failed", failure: { message: expect.stringMatching(/not ready/u) } },
    });
    expect(host.commands()).toEqual([]);
  });

  it("sends only the row an event touched", async () => {
    host.sync([thread("a"), thread("b"), thread("c")]);
    const list = openList();
    host.sync([thread("a"), thread("b", { title: "Renamed" }), thread("c")]);
    await eventually(() => expect(list.deltas()).toHaveLength(1));
    expect(list.deltas()[0]!.body).toMatchObject({
      lists: { rows: { upsert: [{ id: rowId("b") }] } },
    });
  });

  it("tells the time as of when it is opened", () => {
    host.sync([thread("a")]);
    vi.setSystemTime(NOW + 3 * 3_600_000);
    expect(partsOf(openList(), "a")).toEqual(["ryco", "3 h ago"]);
  });

  it("fetches the top chats once, and lets go when the list closes", async () => {
    host.sync([thread("a")]);
    const list = openList();
    await eventually(() => expect(host.retain).toHaveBeenCalledTimes(1));
    expect(host.retain).toHaveBeenCalledWith(STUDIO, "a", { speculative: true });
    list.close();
    expect(host.release).toHaveBeenCalled();
  });

  it("fetches the chats that wait first, and shows what they ask once it is there", async () => {
    host.sync([
      ...Array.from({ length: 6 }, (_, index) => thread(`done-${index}`)),
      thread("asks", { hasPendingUserInput: true, updatedAt: minutesAgo(50) }),
    ]);
    const list = openList();
    expect(chat(list, "asks").parts).toMatchObject([{ text: "ryco" }, { loading: true }]);
    await eventually(() => expect(host.retain).toHaveBeenCalledTimes(5));
    expect(host.retain.mock.calls[0]![1]).toBe("asks");
  });

  it("asks the machines again when the list is pulled down", async () => {
    host.sync([thread("a")]);
    const list = openList();
    const pulled = host.run("checkMachines");
    await eventually(() =>
      expect(list.read().state.line).toMatchObject({ text: "Checking 1 machine", action: null }),
    );
    await pulled;
    await eventually(() => expect(list.read().state.line).toBeNull());
  });
});

describe("a row's actions", () => {
  beforeEach(() => {
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("a"), thread("b")]);
  });

  it("says which leave the list", () => {
    const { archive, pin, snooze, snoozeTimes, menu } = actionsOf(openList(), "a");
    expect(archive).toMatchObject({ id: "archive", enabled: true, dismisses: true });
    expect(pin).toMatchObject({ id: "pin", dismisses: false });
    expect(snooze).toMatchObject({ id: "tomorrow", shortTitle: "Snooze", dismisses: true });
    expect(snoozeTimes.at(-1)).toMatchObject({ id: "snooze-custom", dismisses: false });
    expect(menu.map((action) => action.id)).toEqual([
      "pin",
      "tomorrow",
      "settle",
      "hide",
      "archive",
      "copy-id",
    ]);
  });

  it("archives, and undoes it", async () => {
    openList();
    const undo = host.open("undo", {});
    expect(undo.read().state.notice).toBeNull();
    expect(await act("a", "archive")).toEqual({ outcome: { kind: "done" } });
    expect(host.commands()).toMatchObject([{ type: "thread.archive", threadId: "a" }]);
    const { notice } = undo.read().state;
    expect(notice).toMatchObject({
      message: "Archived",
      detail: null,
      undoLabel: "Undo. Archived: Chat a",
      undoDisabled: false,
    });
    expect(await host.run("undo", { noticeId: notice!.id })).toMatchObject({
      value: { failure: null },
    });
    expect(host.commands()[1]).toMatchObject({
      type: "thread.sidebar.undo",
      threadId: "a",
      undoCommandId: host.commands()[0]!.commandId,
    });
    await eventually(() => expect(undo.read().state.notice).toBeNull());
  });

  it("does not name a temporary chat in its undo notice while the screen is shared", async () => {
    const rule = { afterMinutes: 60, onClose: false, onSettle: false };
    host.sync([thread("a", { temporary: { rule, since: minutesAgo(5) } })]);
    openList();
    const undo = host.open("undo", {});
    await act("a", "archive");
    expect(undo.read().state.notice?.undoLabel).toBe("Undo. Archived: Chat a");
    host.core.settings.sharingMode.setCaptured(true);
    await eventually(() => expect(undo.read().state.notice?.undoLabel).toBe("Undo"));
  });

  it("reports a refused command and a refused undo", async () => {
    openList();
    host.dispatchCommand.mockRejectedValueOnce(new Error("Disk full."));
    expect(await act("a", "archive")).toEqual({
      outcome: {
        kind: "failed",
        failure: { title: "Could not archive chat", message: "Disk full." },
      },
    });
    const undo = host.open("undo", {});
    expect(undo.read().state.notice).toBeNull();
    await act("a", "settle");
    host.dispatchCommand.mockRejectedValueOnce(new Error("Too late."));
    const noticeId = undo.read().state.notice!.id;
    expect((await host.run("undo", { noticeId })).value).toEqual({
      failure: { title: "Could not undo that", message: "Too late." },
    });
  });

  it("keeps pins on this device", async () => {
    const list = openList();
    expect(await act("b", "pin")).toEqual({ outcome: { kind: "done" } });
    expect(lines(list)).toEqual(["Recent", "b", "a"]);
    expect(partsOf(list, "b")).toEqual(["ryco", "Pinned", "5 min ago"]);
    expect(await act("b", "pin")).toEqual({ outcome: { kind: "done" } });
    expect(host.commands()).toEqual([]);
    await eventually(() => expect(host.storage.size).toBeGreaterThan(0));

    const { storage } = host;
    host.dispose();
    vi.restoreAllMocks();
    host = await startChatsHost(storage);
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("a"), thread("b")]);
    const again = openList();
    await eventually(() => expect(lines(again)[1]).toBe("b"));
  });

  it("copies an id and asks for a snooze time", async () => {
    openList();
    expect(await act("a", "copy-id")).toEqual({
      outcome: { kind: "copy", text: "a", message: "Chat ID copied" },
    });
    expect(await act("a", "snooze-custom")).toEqual({ outcome: { kind: "ask-snooze-time" } });
    const until = minutesAgo(-120);
    await host.run("snoozeUntil", { rowId: rowId("a"), until });
    expect(host.commands()).toMatchObject([{ type: "thread.snooze", snoozedUntil: until }]);
    expect(host.open("undo", {}).read().state.notice).toMatchObject({
      message: expect.stringMatching(/^Snoozed until \d/u),
    });
  });

  it("refuses a row that left the list meanwhile", async () => {
    openList();
    expect(await act("missing", "archive")).toMatchObject({ outcome: { kind: "failed" } });
    expect(
      (await host.run("snoozeUntil", { rowId: "missing", until: minutesAgo(-5) })).value,
    ).toMatchObject({ failure: { title: "Could not update chat" } });
  });

  it("offers a device that may only read no change", () => {
    host.setConnected(STUDIO, true, "client");
    const list = openList();
    expect(actionsOf(list, "a")).toMatchObject({ archive: null, snooze: null, snoozeTimes: [] });
    expect(chat(list, "a").accessibilityLabel).toContain("View only");
    expect(list.read().state.machinePicker.machines[0]!.kindLabel).toContain("view only");
  });
});

describe("waking from a snooze", () => {
  it("says so until the chat is opened", async () => {
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("a", { snoozedUntil: minutesAgo(2), snoozedAt: minutesAgo(50) })]);
    const list = openList();
    expect(partsOf(list, "a")).toEqual(["ryco", "Woke", "2 min ago"]);
    await host.run("opened", { rowId: rowId("a") });
    await eventually(() => expect(partsOf(list, "a")).toEqual(["ryco", "5 min ago"]));
  });
});

describe("Command-1 to Command-9", () => {
  const openAt = async (position: number) => (await host.run("openAt", { position })).value;

  it("opens the chats as the list shows them, folded ones left out", async () => {
    host.addMachine(STUDIO, "Studio");
    host.sync([
      thread("idle"),
      thread("works", running("works")),
      thread("over", settled),
      thread("later", { snoozedUntil: minutesAgo(-90), snoozedAt: minutesAgo(5) }),
    ]);
    const list = openList();
    expect(await openAt(0)).toEqual({ chat: { environmentId: STUDIO, threadId: "works" } });
    expect(await openAt(1)).toEqual({ chat: { environmentId: STUDIO, threadId: "idle" } });
    expect(await openAt(2)).toEqual({ chat: null });
    await host.run("toggleShelf", { shelf: "settled" });
    await eventually(() => expect(lines(list)).toContain("over"));
    expect(await openAt(2)).toEqual({ chat: { environmentId: STUDIO, threadId: "over" } });
  });
});

describe("the custom snooze form", () => {
  it("steps a draft and resolves it", async () => {
    const edit = async (payload: Record<string, unknown>) =>
      (await host.run("editSnooze", payload)).value as {
        draft: Record<string, unknown>;
        dayLabel: string;
        timeLabel: string;
        canStepDayBack: boolean;
      };
    const first = await edit({ draft: null, edit: null });
    expect(first).toMatchObject({ dayLabel: "Today", canStepDayBack: false });
    // As this machine writes times, like every other time on the screen.
    expect(first.timeLabel).toBe(clockTime(new Date(NOW + 3_600_000)));
    const next = await edit({ draft: first.draft, edit: "later-day" });
    expect(next).toMatchObject({ dayLabel: "Tomorrow", canStepDayBack: true });
    expect((await host.run("resolveSnooze", { draft: next.draft })).value).toEqual({
      until: new Date(NOW + 25 * 3_600_000).toISOString(),
      error: null,
    });
    expect(
      (await host.run("resolveSnooze", { draft: { ...next.draft, mode: "duration", amount: "x" } }))
        .value,
    ).toEqual({ until: null, error: "Enter a positive duration." });
  });
});

describe("the archive", () => {
  const archivedAt = minutesAgo(120);

  it("lists, searches and restores", async () => {
    host.addMachine(STUDIO, "Studio");
    host.addMachine(LAPTOP, "Laptop");
    host.sync([thread("a", { archivedAt, title: "Fix login" }), thread("b", { archivedAt })]);
    host.sync([thread("c", { archivedAt }), thread("d")], { environmentId: LAPTOP });
    const all = host.open("archived", { query: "", machineId: null });
    expect(
      all
        .read()
        .state.machines.map((machine) => machine.label)
        .toSorted(),
    ).toEqual(["Laptop", "Studio"]);
    expect(all.read().lists.rows.filter((row) => row.content.kind === "chat")).toHaveLength(3);
    const found = host.open("archived", { query: "login", machineId: STUDIO });
    expect(found.read().lists.rows).toMatchObject([
      { content: { kind: "section", title: "ryco" } },
      {
        id: rowId("a"),
        content: { kind: "chat", archived: "Archived 2 h ago", canRestore: true },
      },
    ]);
    const none = host.open("archived", { query: "zzz", machineId: null });
    expect(none.read().state.emptyState).not.toBeNull();

    expect((await host.run("restore", { rowId: rowId("a") })).value).toEqual({ failure: null });
    expect(host.commands()).toMatchObject([{ type: "thread.unarchive", threadId: "a" }]);
  });

  it("restores nothing on a machine that is away", async () => {
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("a", { archivedAt })]);
    host.goOffline(STUDIO);
    const archive = host.open("archived", { query: "", machineId: null });
    expect(archive.read().lists.rows.at(-1)?.content).toMatchObject({ canRestore: false });
    expect((await host.run("restore", { rowId: rowId("a") })).value).toMatchObject({
      failure: { title: "Could not update chat" },
    });
    expect(host.commands()).toEqual([]);
  });
});

/** The app was closed and opened again: the same storage, a new core. */
async function relaunch() {
  const { storage, clientCache } = host;
  host.dispose();
  vi.restoreAllMocks();
  host = await startChatsHost(storage, clientCache);
}

describe("what the tab remembers", () => {
  it("shows the chip and the fold chosen before the relaunch", async () => {
    const list = openList();
    await host.run("selectFilter", { filter: "done" });
    expect(list.read().state.filter).toBe("done");
    expect(JSON.parse(host.storage.get("ryco.preferences")!)).toEqual({ chatsFilter: "done" });
    await host.run("toggleWorking");

    await relaunch();
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("a", running("a"))]);
    const again = openList();
    await eventually(() => expect(again.read().state.filter).toBe("done"));
    await host.run("selectFilter", { filter: "all" });
    await eventually(() => expect(lines(again)[0]).toBe("> Working, 1 chat"));

    await relaunch();
    expect(openList().read().state.filter).toBe("all");
  });

  it("does not put the saved chip over one chosen while it loads", async () => {
    host.dispose();
    vi.restoreAllMocks();
    const storage = new Map([["ryco.preferences", '{"chatsFilter":"done","baseFontSize":18}']]);
    host = await startChatsHost(storage);
    await host.run("selectFilter", { filter: "working" });
    await eventually(() =>
      expect(JSON.parse(storage.get("ryco.preferences")!)).toEqual({
        chatsFilter: "working",
        baseFontSize: 18,
      }),
    );
    expect(openList().read().state.filter).toBe("working");
  });

  it("groups projects and settles chats as the Expo app was told to", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/ryco/ryco",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:r/r.git" },
      displayName: "ryco/ryco",
      name: "ryco",
    };
    const fill = () => {
      for (const [environmentId, label] of [
        [STUDIO, "Studio"],
        [LAPTOP, "Laptop"],
      ] as const) {
        host.addMachine(environmentId, label);
        host.sync([thread(`old-${label}`, { updatedAt: OLD, latestUserMessageAt: OLD })], {
          environmentId,
          projects: [project("ryco", "ryco", { repositoryIdentity })],
        });
      }
    };
    const OLD = minutesAgo(10 * 24 * 60);
    fill();
    await host.run("selectFilter", { filter: "by-project" });
    const list = openList();
    const headings = (of: List) =>
      of.read().lists.rows.filter((row) => row.content.kind === "section");
    await eventually(() => expect(list.read().state.projectMenu.choices).toHaveLength(1));
    host.preferences.updatePreferences({ sidebarAutoSettleAfterDays: null });
    await eventually(() => expect(headings(list)).toHaveLength(1));

    host.preferences.updatePreferences({ projectGroupingEnabled: false });
    await eventually(() => expect(headings(list)).toHaveLength(2));

    await relaunch();
    fill();
    const again = openList();
    await eventually(() => expect(headings(again)).toHaveLength(2));
    await host.run("selectFilter", { filter: "all" });
    await eventually(() => expect(lines(again)).toHaveLength(3));
    host.preferences.updatePreferences({ sidebarAutoSettleAfterDays: 7 });
    await eventually(() => expect(lines(again).at(-1)).toBe("> Settled, 2 chats"));
  });
});

describe("a project's picture", () => {
  const icon = (revision: string | null, projectId: string, acceptsSaved = true) =>
    host.run("projectIcon", { environmentId: STUDIO, projectId, revision, acceptsSaved });

  it("comes from the machine once, and from memory while it is away", async () => {
    host.addMachine(STUDIO, "Studio");
    host.readIcon.mockResolvedValue({ mimeType: "image/png", dataBase64: "AA==", hash: "h" });
    const source = "data:image/png;base64,AA==";
    expect((await icon("r1", "p1")).value).toEqual({ source, current: true });
    expect((await icon("r1", "p1")).value).toEqual({ source, current: true });
    expect(host.readIcon).toHaveBeenCalledTimes(1);
    host.setConnected(STUDIO, false);
    expect((await icon("r1", "p1")).value).toEqual({ source, current: true });
    expect((await icon(null, "p2")).error?.code).toBe("unavailable");
  });

  it("is not kept when the machine went away before it answered", async () => {
    host.addMachine(STUDIO, "Studio");
    const png = { mimeType: "image/png", dataBase64: "AA==", hash: "h" };
    let answer = (_icon: typeof png) => {};
    host.readIcon.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const late = icon("r1", "late");
    await eventually(() => expect(host.readIcon).toHaveBeenCalledTimes(1));
    host.setConnected(STUDIO, false);
    answer(png);
    await late;

    host.setConnected(STUDIO, true);
    host.readIcon.mockResolvedValue(png);
    await icon("r1", "kept");
    const kept = async () =>
      (
        await host.clientCache.getAllAsync(
          "SELECT * FROM saved_queries WHERE query_key <> 'server-config'",
          [],
        )
      ).map((row) => JSON.stringify(row));
    await eventually(async () => expect(await kept()).toHaveLength(1));
    expect((await kept())[0]).toContain("kept");
  });

  it("shows the one from before the relaunch, then asks whether it changed", async () => {
    const png = (dataBase64: string) => ({ mimeType: "image/png", dataBase64, hash: dataBase64 });
    host.addMachine(STUDIO, "Studio");
    host.readIcon.mockResolvedValue(png("AA=="));
    await icon("r1", "p1");
    await icon(null, "p2");
    // The app keeps them after a moment, not with every answer.
    await eventually(async () => {
      const rows = await host.clientCache.getAllAsync(
        "SELECT * FROM saved_queries WHERE query_key <> 'server-config'",
        [],
      );
      expect(rows).toHaveLength(2);
    });

    await relaunch();
    const saved = { source: "data:image/png;base64,AA==" };
    expect((await icon("r1", "p1")).value).toEqual({ ...saved, current: true });
    expect((await icon(null, "p2")).value).toEqual({ ...saved, current: false });
    expect((await icon(null, "p2", false)).value).toEqual({ ...saved, current: false });
    expect(host.readIcon).not.toHaveBeenCalled();

    host.addMachine(STUDIO, "Studio");
    host.readIcon.mockResolvedValue(png("BB=="));
    const changed = { source: "data:image/png;base64,BB==", current: true };
    expect((await icon(null, "p2", false)).value).toEqual(changed);
    expect(host.readIcon).toHaveBeenCalledTimes(1);
  });
});

describe("a work group", () => {
  const child = (id: string, fields = {}) => thread(id, { ...lineage, ...fields });
  const sent = (type: string) =>
    host.dispatchCommand.mock.calls.flatMap(([command]) =>
      command.type === type ? [command] : [],
    );
  const busy = () => [
    thread("host", running("host")),
    child("asks", { hasPendingApprovals: true }),
    child("one"),
    child("two"),
  ];

  beforeEach(() =>
    host.addMachine(STUDIO, "Studio", "owner", (config) => ({
      ...config,
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, threadWorkGroups: true },
      },
    })),
  );

  it("opens the chat that waits, from its button and from its menu", async () => {
    host.sync(busy());
    const list = openList();
    expect(group(list, "host")).toMatchObject({
      expanded: false,
      compact: true,
      now: null,
      waiting: { label: "Approval", environmentId: STUDIO, threadId: "asks", rowId: rowId("asks") },
    });
    expect(await actOnGroup("host", "open-waiting")).toMatchObject({
      outcome: { kind: "open-chat", threadId: "asks" },
    });
  });

  it("stays open while the list changes around it, and across chips", async () => {
    host.sync(busy());
    const list = openList();
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    const members = () => lines(list).filter((line) => line.startsWith("  "));
    expect(members()).toEqual(["  host", "  asks", "  one", "  two"]);
    host.sync([...busy(), child("three"), thread("other")]);
    await eventually(() => expect(members()).toHaveLength(5));
    await host.run("selectFilter", { filter: "working" });
    await host.run("selectFilter", { filter: "all" });
    expect(members()).toHaveLength(5);
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    expect(members()).toEqual([]);
  });

  it("is passed over by Command-1 while it is closed", async () => {
    host.sync([thread("host", running("host")), child("one"), thread("other")]);
    openList();
    const first = async () => (await host.run("openAt", { position: 0 })).value;
    expect(await first()).toMatchObject({ chat: { threadId: "other" } });
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    expect(await first()).toMatchObject({ chat: { threadId: "host" } });
  });

  it("stays open when its first chat is another one", async () => {
    const below = { lineage: { ...lineage.lineage, parentThreadId: "one" } };
    const rest = [child("one"), child("two", { ...below, ...running("two") })];
    host.sync([thread("host"), ...rest]);
    const list = openList();
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    host.sync([thread("host", { archivedAt: minutesAgo(1) }), ...rest]);
    await eventually(() => expect(group(list, "one")).toMatchObject({ expanded: true }));
    await host.run("toggleWorkGroup", { rowId: groupId("one") });
    host.sync([thread("host"), ...rest]);
    await eventually(() => expect(group(list, "host")).toMatchObject({ expanded: false }));
  });

  it("writes again only the rows that a toggle changes", async () => {
    host.sync([...busy(), thread("a"), thread("b"), thread("c", running("c"))]);
    const list = openList();
    const before = new Map(list.read().lists.rows.map((row) => [row.id, row]));
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    const changed = list
      .read()
      .lists.rows.filter((row) => before.has(row.id) && before.get(row.id) !== row);
    expect(changed.map(({ id }) => id)).toEqual([groupId("host")]);
  });

  it("shows a long one's finished chats when asked, and closes at its end", async () => {
    const old = Array.from({ length: 24 }, (_, index) => child(`t${index}`));
    host.sync([thread("host", running("host")), ...old]);
    const list = openList();
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    expect(lines(list)).toContain("  Show 15 finished");
    await host.run("showWholeGroup", { rowId: groupId("host") });
    expect(lines(list).filter((line) => line.startsWith("  "))).toHaveLength(26);
    expect(lines(list)).toContain("  Close");
  });

  it("is found by its name, closed, above the chats it is not counted with", async () => {
    host.sync([
      thread("host", { workGroup: { customTitle: "Native app" } }),
      child("one", { title: "Native icons" }),
    ]);
    openList();
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    const search = host.open("search", { query: "native" });
    const rows = () => search.read().lists.rows;
    expect(search.read().state.heading).toBe("1 group, 1 chat");
    expect(host.open("search", { query: "native app" }).read().state.heading).toBe("1 group");
    expect(rows().map(({ id }) => id)).toEqual([`found:${rowId("host")}`, rowId("one")]);
    expect(rows()[0]!.content).toMatchObject({ titleHit: "Native", expanded: false });
    expect(rows()[1]!.content).toMatchObject({
      parts: [{}, { text: "Native app", icon: "group" }, {}],
    });
    await host.run("toggleWorkGroup", { rowId: `found:${rowId("host")}` });
    expect(rows()).toHaveLength(4);
    // The next search has it closed again, and the list keeps it open.
    const next = host.open("search", { query: "native a" });
    expect(next.read().lists.rows.map(({ id }) => id)).toEqual([`found:${rowId("host")}`]);
  });

  it("still takes the name typed while its row moved", async () => {
    const below = { lineage: { ...lineage.lineage, parentThreadId: "one" } };
    const chain = (fields = {}) => [child("one", fields), child("two", { ...below, ...fields })];
    host.sync([thread("host", running("host")), ...chain()]);
    openList();
    await actOnGroup("host", "rename");
    const rename = async (name: string) =>
      (await host.run("renameGroup", { rowId: groupId("host"), name })).value;
    // Its first chat left, and with that its row has another id.
    host.sync([thread("host", { archivedAt: minutesAgo(1) }), ...chain()]);
    expect(await rename("From above")).toEqual({ failure: null });
    // All of it settled: it stands on the closed shelf.
    host.sync([thread("host", settled), ...chain(settled)]);
    expect(await rename("From the shelf")).toEqual({ failure: null });
    expect(sent("thread.work-group.rename")).toMatchObject([
      { threadId: "one", title: "From above" },
      { threadId: "host", title: "From the shelf" },
    ]);
  });

  it("asks for a name and saves it where the shown one is", async () => {
    host.sync(busy());
    openList();
    expect(await actOnGroup("host", "rename")).toMatchObject({
      outcome: { kind: "ask-group-name", form: { name: "Chat host", defaultLabel: null } },
    });
    const rename = async (name: string | null) =>
      (await host.run("renameGroup", { rowId: groupId("host"), name })).value;
    expect(await rename("  Native\napp ")).toEqual({ failure: null });
    expect(sent("thread.work-group.rename")).toMatchObject([
      { threadId: "host", title: "Native app" },
    ]);
    // Neither nothing nor the same name is sent.
    await rename("  ");
    await rename("Chat host");
    expect(sent("thread.work-group.rename")).toHaveLength(1);
    // Its machine left while the name was typed.
    host.goOffline(STUDIO);
    await eventually(async () =>
      expect(await rename("Too late")).toMatchObject({
        failure: { title: "Could not rename the group" },
      }),
    );
    expect(sent("thread.work-group.rename").at(-1)).not.toMatchObject({ title: "Too late" });
  });

  it("does not offer a name to a machine that keeps none, or is away", async () => {
    host.addMachine(LAPTOP, "Laptop");
    host.sync(busy(), { environmentId: LAPTOP });
    const list = openList();
    const rename = (machine: typeof STUDIO) => {
      const row = list.read().lists.rows.find(({ id }) => id === `group:${rowId("host", machine)}`);
      if (row?.content.kind !== "group") throw new Error("The group is not listed.");
      return row.content.menu.find(({ id }) => id === "rename")!.enabled;
    };
    expect(rename(LAPTOP)).toBe(false);
    host.sync(busy());
    await eventually(() => expect(rename(STUDIO)).toBe(true));
    host.goOffline(STUDIO);
    await eventually(() => expect(rename(STUDIO)).toBe(false));
  });

  it("settles what is finished, with one way back", async () => {
    host.sync(busy());
    openList();
    const undo = host.open("undo", {});
    expect(await actOnGroup("host", "settle-finished")).toEqual({ outcome: { kind: "done" } });
    expect(sent("thread.settle").map(({ threadId }) => threadId)).toEqual(["one", "two"]);
    const { notice } = undo.read().state;
    expect(notice).toMatchObject({
      message: "2 chats settled",
      undoLabel: "Undo. 2 chats settled",
    });
    await host.run("undo", { noticeId: notice!.id });
    expect(sent("thread.sidebar.undo")).toHaveLength(2);
  });

  it("archives only what it asked about and what is still finished", async () => {
    host.sync(busy());
    openList();
    const { outcome } = await actOnGroup("host", "archive-finished");
    if (outcome.kind !== "ask-archive") throw new Error("It did not ask.");
    expect(outcome.question.chatIds).toEqual([rowId("one"), rowId("two")]);
    expect(sent("thread.archive")).toEqual([]);
    // Meanwhile one goes on and another ends.
    host.sync([busy()[0]!, busy()[1]!, child("one"), child("two", running("two")), child("three")]);
    const { chatIds } = outcome.question;
    const { value } = await host.run("archiveGroup", { rowId: groupId("host"), chatIds });
    expect(value).toEqual({ failure: null });
    expect(sent("thread.archive").map(({ threadId }) => threadId)).toEqual(["one"]);
    expect(host.open("undo", {}).read().state.notice).toMatchObject({ message: "1 chat archived" });
  });

  it("pins and lets go of its first chat", async () => {
    host.sync(busy());
    const list = openList();
    await actOnGroup("host", "pin-group");
    expect(group(list, "host").pin).toMatchObject({ id: "unpin-group" });
    expect(lines(list).join()).toContain("[Chat host]");
    await actOnGroup("host", "unpin-group");
    expect(group(list, "host").pin).toMatchObject({ id: "pin-group" });
  });

  it("says that a pin takes a chat out, and does", async () => {
    host.sync(busy());
    const list = openList();
    const pin = actionsOf(list, "asks").menu.find(({ id }) => id === "pin");
    expect(pin).toMatchObject({ detail: "Takes it out of the group" });
    await act("one", "pin");
    expect(chat(list, "one").parts.map(({ text }) => text)).toContain("from Chat host");
  });

  it("says so when it is gone before the finger is up", async () => {
    host.sync(busy());
    openList();
    expect(await actOnGroup("gone", "rename")).toMatchObject({
      outcome: { kind: "failed", failure: { message: expect.stringContaining("group changed") } },
    });
    expect((await host.run("details", { rowId: groupId("gone") })).value).toEqual({
      details: null,
    });
  });

  it("lists under a long press its facts and all it offers", async () => {
    host.sync(busy());
    openList();
    const { value } = await host.run("details", { rowId: groupId("host") });
    expect(value).toMatchObject({
      details: {
        title: "Chat host",
        facts: [{ label: "State", value: "1 needs approval, 1 working, 2 done" }, {}, {}, {}, {}],
        actions: [
          { id: "open-waiting" },
          { id: "rename" },
          { id: "pin-group" },
          { id: "settle-finished" },
          { id: "archive-finished" },
        ],
      },
    });
  });
});
