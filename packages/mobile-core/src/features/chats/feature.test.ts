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
        return `${content.title} · ${content.count}`;
      case "shelf":
        return `${content.expanded ? "v" : ">"} ${content.title} · ${content.count}`;
      case "chat":
        return `${content.nested ? "  " : ""}${content.threadId}`;
      case "delegated":
        return content.summary;
      case "show-more":
        return content.label;
    }
  });
const chat = (list: List, id: string) => {
  const content = list.read().lists.rows.find((row) => row.id === rowId(id))?.content;
  if (content?.kind !== "chat") throw new Error(`${id} is not listed.`);
  return content;
};
const actionsOf = (list: List, id: string) =>
  list.read().state.actionSets.find((set) => set.id === chat(list, id).actionsId)!;
const act = async (id: string, actionId: string) =>
  (await host.run("runAction", { rowId: rowId(id), actionId })).value;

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
      "Needs you · 1",
      "asks",
      "Working · 1",
      "works",
      "Recent · 1",
      "idle",
      "> Snoozed · 1",
      "> Done · 1",
      "> Hidden · 1",
    ]);
    const { state } = list.read();
    expect(state).toMatchObject({ archivedCount: 1, emptyState: null, connection: null });
    expect(state.chips.map(({ label, count }) => [label, count])).toEqual([
      ["All", null],
      ["Needs you", 1],
      ["Working", 1],
      ["Done", null],
      ["By project", null],
    ]);
    expect(state.machines).toMatchObject([{ id: STUDIO, label: "Studio", tone: "connected" }]);
  });

  it("says what a row shows", () => {
    host.sync([
      thread("asks", { hasPendingApprovals: true, title: "Fix login" }),
      thread("idle", { branch: "feature/login" }),
    ]);
    const list = openList();
    expect(chat(list, "asks")).toMatchObject({
      title: "Fix login",
      state: "needs-input",
      timeLabel: "5m",
      projectLabel: "ryco",
      projectIcon: { environmentId: STUDIO, projectId: "ryco", revision: null, readable: true },
      workspace: "original",
      machineLabel: "Studio",
      roleLabel: null,
    });
    expect(chat(list, "asks").status).not.toBeNull();
    expect(chat(list, "asks").accessibilityLabel).toContain("Fix login, ");
    // Its section says it already.
    expect(chat(list, "idle").status).toBeNull();
  });

  it("filters, and unfolds shelves and a delegated group", async () => {
    host.sync([
      thread("host"),
      thread("child", { ...lineage, ...running("child") }),
      thread("over", settled),
    ]);
    const list = openList();
    const folded = lines(list);
    expect(folded).toEqual(["Recent · 1", "host", expect.stringContaining("1"), "> Done · 1"]);
    await host.run("toggleGroup", { hostId: rowId("host") });
    await host.run("toggleShelf", { shelf: "settled" });
    expect(lines(list)).toEqual(["Recent · 1", "host", folded[2], "  child", "v Done · 1", "over"]);

    const { listKey } = list.read().state;
    await host.run("selectFilter", { filter: "done" });
    expect(lines(list)).toEqual(["v Done · 1", "over"]);
    expect(list.read().state.listKey).not.toBe(listKey);
    await host.run("selectFilter", { filter: "needs-you" });
    expect(list.read().state.emptyState).toMatchObject({ action: "clear-filter" });
    await host.run("clearFilters");
    // A list opened again starts folded.
    expect(lines(list)).toEqual(folded);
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
    const { projectChoices } = list.read().state;
    expect(projectChoices.map((choice) => choice.title).toSorted()).toEqual(["ryco", "site"]);
    await host.run("selectProject", {
      projectId: projectChoices.find((choice) => choice.title === "site")!.id,
    });
    expect(lines(list)).toEqual(["Recent · 1", "b"]);
    // Another machine has other projects.
    await host.run("selectMachine", { machineId: LAPTOP });
    expect(list.read().state.selectedProjectId).toBeNull();
    expect(lines(list)).toEqual(["Recent · 1", "c"]);
  });

  it("lists projects with their work and machines", async () => {
    host.sync([thread("a"), thread("b")]);
    const list = openList();
    expect(list.read().lists.projects).toEqual([]);
    await host.run("selectFilter", { filter: "by-project" });
    expect(list.read().lists.rows).toEqual([]);
    expect(list.read().lists.projects).toMatchObject([
      {
        title: "ryco",
        path: "/work/ryco",
        tasks: "2 tasks",
        machines: [{ label: "Studio", notes: [] }],
        icon: { environmentId: STUDIO, projectId: "ryco" },
      },
    ]);
  });

  it("tells a list on its way from an empty one", () => {
    const list = openList();
    expect(list.read().state).toMatchObject({ loading: true, emptyState: null });
  });

  it("offers to add a project where there is none", () => {
    host.sync([], { projects: [] });
    expect(openList().read().state).toMatchObject({
      loading: false,
      emptyState: { action: "show-projects" },
    });
  });

  it("keeps the last list of a machine that went away, read only", async () => {
    host.sync([thread("a")]);
    const list = openList();
    host.goOffline(STUDIO);
    await eventually(() => expect(list.read().state.connection).not.toBeNull());
    expect(chat(list, "a")).toMatchObject({ projectIcon: { readable: false } });
    expect(actionsOf(list, "a")).toMatchObject({
      archive: null,
      snooze: [],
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
    expect(chat(openList(), "a").timeLabel).toBe("3h");
  });

  it("fetches the top chats once, and lets go when the list closes", async () => {
    host.sync([thread("a")]);
    const list = openList();
    await eventually(() => expect(host.retain).toHaveBeenCalledTimes(1));
    expect(host.retain).toHaveBeenCalledWith(STUDIO, "a", { speculative: true });
    list.close();
    expect(host.release).toHaveBeenCalled();
  });
});

describe("a row's actions", () => {
  beforeEach(() => {
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("a"), thread("b")]);
  });

  it("says which leave the list", () => {
    const { archive, snooze, menu } = actionsOf(openList(), "a");
    expect(archive).toMatchObject({ id: "archive", enabled: true, dismisses: true });
    expect(snooze.at(-1)).toMatchObject({ id: "snooze-custom", dismisses: false });
    expect(menu.map((action) => action.id)).toEqual([
      "pin",
      "settle",
      ...snooze.map((action) => action.id),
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
    expect(notice).toMatchObject({ undoDisabled: false });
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

  it("reports a refused command and a refused undo", async () => {
    openList();
    host.dispatchCommand.mockRejectedValueOnce(new Error("Disk full."));
    expect(await act("a", "archive")).toEqual({
      outcome: {
        kind: "failed",
        failure: { title: "Could not archive task", message: "Disk full." },
      },
    });
    const undo = host.open("undo", {});
    expect(undo.read().state.notice).toBeNull();
    await act("a", "settle");
    host.dispatchCommand.mockRejectedValueOnce(new Error("Too late."));
    const noticeId = undo.read().state.notice!.id;
    expect((await host.run("undo", { noticeId })).value).toEqual({
      failure: { title: "Could not undo task action", message: "Too late." },
    });
  });

  it("keeps pins on this device", async () => {
    const list = openList();
    expect(await act("b", "pin")).toEqual({ outcome: { kind: "pin-changed" } });
    expect(lines(list)).toEqual(["Pinned · 1", "b", "Recent · 1", "a"]);
    expect(list.read().state.pinnedCount).toBe(1);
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
    await eventually(() => expect(lines(again)[0]).toBe("Pinned · 1"));
  });

  it("copies an id and asks for a snooze time", async () => {
    openList();
    expect(await act("a", "copy-id")).toEqual({ outcome: { kind: "copy", text: "a" } });
    expect(await act("a", "snooze-custom")).toEqual({ outcome: { kind: "ask-snooze-time" } });
    const until = minutesAgo(-120);
    await host.run("snoozeUntil", { rowId: rowId("a"), until });
    expect(host.commands()).toMatchObject([{ type: "thread.snooze", snoozedUntil: until }]);
  });

  it("refuses a row that left the list meanwhile", async () => {
    openList();
    expect(await act("missing", "archive")).toMatchObject({ outcome: { kind: "failed" } });
    expect(
      (await host.run("snoozeUntil", { rowId: "missing", until: minutesAgo(-5) })).value,
    ).toMatchObject({ failure: { title: "Could not update task" } });
  });

  it("offers a device that may only read no change", () => {
    host.setConnected(STUDIO, true, "client");
    const list = openList();
    expect(actionsOf(list, "a")).toMatchObject({ archive: null, snooze: [] });
    expect(chat(list, "a").roleLabel).not.toBeNull();
  });
});

describe("waking from a snooze", () => {
  it("says so until the chat is opened", async () => {
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("a", { snoozedUntil: minutesAgo(2), snoozedAt: minutesAgo(50) })]);
    const list = openList();
    expect(chat(list, "a").woke).toBe(true);
    expect(lines(list)[0]).toBe("Needs you · 1");
    await host.run("opened", { rowId: rowId("a") });
    await eventually(() => expect(chat(list, "a").woke).toBe(false));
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
        canStepDayBack: boolean;
      };
    const first = await edit({ draft: null, edit: null });
    expect(first).toMatchObject({ dayLabel: "Today", canStepDayBack: false });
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
        content: { kind: "chat", archived: "Archived 2h", canRestore: true },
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
      failure: { title: "Could not update task" },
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
  it("shows the chip chosen before the relaunch, and all again once cleared", async () => {
    const list = openList();
    await host.run("selectFilter", { filter: "done" });
    expect(list.read().state.filter).toBe("done");
    expect(JSON.parse(host.storage.get("ryco.preferences")!)).toEqual({ chatsFilter: "done" });

    await relaunch();
    const again = openList();
    await eventually(() => expect(again.read().state.filter).toBe("done"));
    await host.run("clearFilters");
    await eventually(() => expect(again.read().state.filter).toBe("all"));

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
    await eventually(() => expect(list.read().lists.projects).toHaveLength(1));

    host.preferences.updatePreferences({
      projectGroupingEnabled: false,
      sidebarAutoSettleAfterDays: null,
    });
    await eventually(() => expect(list.read().lists.projects).toHaveLength(2));

    await relaunch();
    fill();
    const again = openList();
    await eventually(() => expect(again.read().lists.projects).toHaveLength(2));
    await host.run("selectFilter", { filter: "all" });
    await eventually(() => expect(lines(again)[0]).toBe("Recent · 2"));
    host.preferences.updatePreferences({ sidebarAutoSettleAfterDays: 7 });
    await eventually(() => expect(lines(again)[0]).not.toBe("Recent · 2"));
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
      (await host.clientCache.getAllAsync("SELECT * FROM saved_queries", [])).map((row) =>
        JSON.stringify(row),
      );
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
      const rows = await host.clientCache.getAllAsync("SELECT * FROM saved_queries", []);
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
