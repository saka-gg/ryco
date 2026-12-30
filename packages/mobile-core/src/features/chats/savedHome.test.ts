import type { EnvironmentId } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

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
import { eventually, settle } from "../../../test/support/eventually.ts";
import { purgeEnvironmentDeviceData } from "../../persistence/environmentDevicePurge.ts";
import { appAccessSource } from "../access/source.ts";

let host: Awaited<ReturnType<typeof startChatsHost>>;
const startedBy = (parent: string) => ({
  lineage: { parentThreadId: parent, rootThreadId: parent, relationship: "delegated" },
});
const temporary = {
  temporary: { rule: { kind: "manual" }, since: minutesAgo(30) },
};
const SECRET = "private words";

type List = ReturnType<typeof openList>;
const openList = () => host.open("list", {});
const rows = (list: List) => list.read().lists.rows;
const ids = (list: List) => rows(list).map(({ id }) => id);
const groupId = (id: string) => `group:${rowId(id)}`;
const group = (list: List, id: string) => {
  const content = rows(list).find((row) => row.id === groupId(id))?.content;
  return content?.kind === "group" ? content : null;
};
/** Everything this phone holds, in its database and beside it. */
const kept = async () => {
  const tables = await host.clientCache.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
    [],
  );
  const stored = await Promise.all(
    tables.map(({ name }) => host.clientCache.getAllAsync(`SELECT * FROM ${name}`, [])),
  );
  return JSON.stringify([stored, [...host.storage]]);
};
const savedChats = async (environmentId: EnvironmentId = STUDIO) =>
  (
    await host.clientCache.getAllAsync<{ thread_id: string }>(
      "SELECT thread_id FROM environment_threads WHERE environment_id = ? ORDER BY thread_id",
      [environmentId],
    )
  ).map((row) => row.thread_id);
/** The app leaves the front, and holds these chats of the machine then. */
const saved = async (chats: ReadonlyArray<string>, environmentId = STUDIO) => {
  host.leaveFront();
  await eventually(async () =>
    expect(await savedChats(environmentId)).toEqual([...chats].toSorted()),
  );
};
async function relaunch() {
  const { storage, clientCache } = host;
  host.dispose();
  vi.restoreAllMocks();
  host = await startChatsHost(storage, clientCache);
  await host.launched();
}

/** Stop a relaunch just before SQLite hands back the saved chats. */
async function relaunchWithRowsHeld() {
  host.sync([thread("saved")]);
  await saved(["saved"]);
  const { storage, clientCache } = host;
  host.dispose();
  vi.restoreAllMocks();
  const reading = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  host = await startChatsHost(storage, {
    ...clientCache,
    getAllAsync: async <T>(...args: Parameters<typeof clientCache.getAllAsync>) => {
      const rows = await clientCache.getAllAsync<T>(...args);
      if (args[0].includes("SELECT thread_id, payload FROM environment_threads")) {
        reading.resolve();
        await resume.promise;
      }
      return rows;
    },
  });
  await reading.promise;
  return resume.resolve;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  host = await startChatsHost();
  await host.launched();
  await host.pairMachine(STUDIO, "Studio");
});
afterEach(() => {
  host.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const WORKTREE = {
  worktreeId: "w-brief",
  projectId: "ryco",
  branch: SECRET,
  worktreePath: "/work/brief",
  origin: "manual",
  prNumber: null,
  issueNumber: null,
  prTitle: null,
  issueTitle: null,
  workItemKey: null,
  workItemTitle: null,
  createdAt: minutesAgo(10),
  updatedAt: minutesAgo(10),
  archivedAt: null,
  manualPosition: 0,
};
const day = () => [
  thread("host", running("host")),
  thread("one", startedBy("host")),
  thread("two", startedBy("host")),
  thread("alone"),
  thread("over", { settledOverride: "settled", settledAt: minutesAgo(20) }),
];

describe("the home after a restart", () => {
  it("opens the workspace while the saved list is still on its way", async () => {
    const resume = await relaunchWithRowsHeld();
    vi.spyOn(host.core.registry.catalog, "readBearerToken").mockResolvedValue("paired");
    const gate = appAccessSource(host.core);
    const stop = gate.subscribe(() => {});
    try {
      await eventually(() => expect(gate.read()).toBe("unlocked"));
      expect(host.core.savedContent.launched.read()).toBe(false);
      const list = openList();
      expect(ids(list)).toEqual([]);
      expect(list.read().state).toMatchObject({ loading: true, emptyState: null });
      resume();
      await host.until(() => expect(ids(list)).toContain(rowId("saved")));
      expect(list.read().state).toMatchObject({ loading: false, emptyState: null });
      expect(gate.read()).toBe("unlocked");
    } finally {
      resume();
      stop();
    }
  });

  it("shows a faster live list at once and never swaps it for a late saved one", async () => {
    const resume = await relaunchWithRowsHeld();
    const list = openList();
    host.addMachine(STUDIO, "Studio");
    host.sync([thread("live")]);
    await host.until(() => expect(ids(list)).toContain(rowId("live")));
    expect(list.read().state.loading).toBe(false);
    resume();
    await host.launched();
    expect(ids(list)).toContain(rowId("live"));
    expect(JSON.stringify(list.deltas())).not.toContain(rowId("saved"));
  });

  it("is there before any machine answered, as it was", async () => {
    host.sync([...day(), thread("page", { projectId: "site" })], {
      projects: [project("ryco", "ryco"), project("site", "site")],
    });
    const before = openList();
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    const shown = ids(before);
    expect(shown).toContain(groupId("host"));
    await saved(["host", "one", "two", "alone", "over", "page"]);

    await relaunch();
    const list = openList();
    expect(ids(list).toSorted()).toEqual(shown.toSorted());
    expect(group(list, "host")).toMatchObject({ expanded: true });
    const { state } = list.read();
    expect(state).toMatchObject({ loading: false, emptyState: null });
    expect(state.projectMenu.choices.map(({ title }) => title)).toEqual(
      expect.arrayContaining(["ryco", "site"]),
    );
    expect(state.machinePicker.machines).toMatchObject([{ id: STUDIO, label: "Studio" }]);
  });

  it("says that the machine is offline, and lets nothing be done on it", async () => {
    host.sync(day());
    await saved(["host", "one", "two", "alone", "over"]);
    await relaunch();
    host.setConnected(STUDIO, false);
    const list = openList();
    await eventually(() =>
      expect(list.read().state.line).toMatchObject({ strong: "Studio", text: "offline" }),
    );
    const { value } = await host.run("runAction", { rowId: rowId("alone"), actionId: "archive" });
    expect(value).toMatchObject({ outcome: { kind: "failed", failure: expect.anything() } });
    expect(host.commands()).toEqual([]);
  });

  it("changes in place once the machine answers", async () => {
    host.sync(day());
    openList();
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    await saved(["host", "one", "two", "alone", "over"]);
    await relaunch();
    const list = openList();
    const shown = ids(list);
    host.addMachine(STUDIO, "Studio");
    // Connected, and its list has not arrived: what was saved stays.
    await settle();
    expect(ids(list).toSorted()).toEqual(shown.toSorted());
    expect(list.deltas().filter((sent) => JSON.stringify(sent).includes('"rows":[]'))).toEqual([]);
    const { value } = await host.run("runAction", { rowId: rowId("alone"), actionId: "archive" });
    expect(value).toMatchObject({ outcome: { kind: "failed", failure: expect.anything() } });
    expect(host.commands()).toEqual([]);

    // "two" was deleted and "alone" archived elsewhere.
    host.sync([
      ...day().filter(({ id }) => id !== "two" && id !== "alone"),
      thread("alone", { archivedAt: minutesAgo(1) }),
    ]);
    await eventually(() => expect(ids(list)).not.toContain(rowId("alone")));
    expect(group(list, "host")).toMatchObject({ expanded: true });
    expect(JSON.stringify(rows(list))).not.toContain("Chat two");
    expect(ids(list)).toEqual(expect.arrayContaining([groupId("host"), `member:${rowId("one")}`]));
    // And they are gone from the phone too.
    await saved(["host", "one", "alone", "over"]);
  });

  it("keeps a machine that does not answer beside one that does", async () => {
    await host.pairMachine(LAPTOP, "Laptop");
    host.sync(day());
    host.sync([thread("far")], { environmentId: LAPTOP });
    await saved(["host", "one", "two", "alone", "over"]);
    await saved(["far"], LAPTOP);
    await relaunch();
    const list = openList();
    host.setConnected(LAPTOP, false);
    host.addMachine(STUDIO, "Studio");
    host.sync(day());
    await eventually(() => expect(list.read().state.line).toMatchObject({ strong: "Laptop" }));
    expect(ids(list)).toContain(rowId("far", LAPTOP));
    expect(ids(list)).toContain(rowId("alone"));
  });

  it("drops what it cannot read, and what an older or later version wrote", async () => {
    await host.pairMachine(LAPTOP, "Laptop");
    host.sync([thread("a"), thread("b")]);
    host.sync([thread("far")], { environmentId: LAPTOP });
    await saved(["a", "b"]);
    await saved(["far"], LAPTOP);
    await host.clientCache.runAsync(
      "UPDATE environment_threads SET payload = '{\"sh' WHERE thread_id = 'a'",
      [],
    );
    await host.clientCache.runAsync(
      "UPDATE environment_envelopes SET payload = replace(payload, '\"schemaVersion\":4', '\"schemaVersion\":99') WHERE environment_id = ?",
      [LAPTOP],
    );
    await relaunch();
    const list = openList();
    expect(ids(list)).toContain(rowId("b"));
    expect(JSON.stringify(rows(list))).not.toMatch(/Chat a"|Chat far/u);
    expect(await savedChats(LAPTOP)).toEqual([]);
  });

  it("saves a whole list again after its damaged file was started over", async () => {
    host.sync([thread("a"), thread("b")]);
    await saved(["a", "b"]);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const table of ["environment_envelopes", "environment_threads"])
      await host.clientCache.execAsync(`DROP TABLE ${table}`);
    // The write that finds out fails; the next one has everything, not only what changed since.
    for (const title of ["Once", "Twice", "Again"]) {
      host.sync([thread("a", { title }), thread("b")]);
      host.leaveFront();
      await settle();
    }
    expect((await savedChats()).toSorted()).toEqual(["a", "b"]);
  });

  it("does not write one machine again when another changes", async () => {
    await host.pairMachine(LAPTOP, "Laptop");
    host.sync([thread("a"), thread("b")]);
    host.sync([thread("far")], { environmentId: LAPTOP });
    await saved(["a", "b"]);
    await saved(["far"], LAPTOP);
    const writes = vi.spyOn(host.clientCache, "runAsync");
    host.sync([thread("a"), thread("b", { title: "Another title" })]);
    host.leaveFront();
    await eventually(async () => expect(await kept()).toContain("Another title"));
    const written = writes.mock.calls.filter(([sql]) => /environment_threads/u.test(sql));
    expect(JSON.stringify(written)).toContain("Another title");
    expect(JSON.stringify(written)).not.toMatch(/laptop|Chat a"/u);
  });
});

describe("a temporary chat", () => {
  it("is not saved, nor anything it says about its group", async () => {
    host.sync(
      [
        thread("host"),
        thread("one", startedBy("host")),
        thread("brief", {
          ...startedBy("host"),
          ...running("brief"),
          ...temporary,
          title: SECRET,
          worktreeId: "w-brief",
        }),
        thread("friend", { workGroup: { peers: [{ threadId: "brief" }] } }),
      ],
      {
        worktrees: [WORKTREE],
      },
    );
    const before = openList();
    expect(JSON.stringify(rows(before))).toContain("1 working");
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    await saved(["host", "one", "friend"]);
    await settle();
    expect(await kept()).not.toMatch(/private words|brief/u);

    await relaunch();
    const list = openList();
    // As it was opened, though all that is left of it has finished.
    expect(group(list, "host")).toMatchObject({ expanded: true });
    expect(JSON.stringify(list.read())).not.toMatch(/private words|brief|\d working/u);
  });

  it("leaves no group behind that it held together, nor its name", async () => {
    host.sync([
      thread("brief", { ...temporary, title: SECRET, workGroup: { title: SECRET } }),
      thread("one", startedBy("brief")),
    ]);
    const before = openList();
    expect(group(before, "brief")).toMatchObject({ title: SECRET });
    await host.run("toggleWorkGroup", { rowId: groupId("brief") });
    await saved(["one"]);
    await relaunch();
    const list = openList();
    expect(ids(list)).toContain(rowId("one"));
    expect(ids(list).filter((id) => id.startsWith("group:"))).toEqual([]);
    expect(await kept()).not.toMatch(/private words|brief/u);
  });

  it("leaves no choice for a group that only it held together", async () => {
    host.sync([
      thread("brief", { ...temporary, title: SECRET }),
      thread("one", startedBy("brief")),
      thread("two", startedBy("brief")),
    ]);
    openList();
    await host.run("toggleWorkGroup", { rowId: groupId("brief") });
    await saved(["one", "two"]);
    await settle();
    expect(host.storage.has("ryco.home.groupChoices.v1")).toBe(false);
    await relaunch();
    expect(ids(openList()).filter((id) => id.startsWith("group:"))).toEqual([]);
  });

  it("goes from what was saved of another machine before it was known to be one", async () => {
    await host.pairMachine(LAPTOP, "Laptop");
    host.sync(
      [thread("far", { workGroup: { peers: [{ environmentId: STUDIO, threadId: "brief" }] } })],
      { environmentId: LAPTOP },
    );
    host.leaveFront();
    await eventually(async () => expect(await kept()).toContain("brief"));
    host.sync([thread("brief", { ...temporary, title: SECRET })]);
    host.leaveFront();
    await eventually(async () => expect(await kept()).not.toMatch(/private words|brief/u));
    // And stays gone when its node deleted it.
    host.sync([]);
    host.sync(
      [
        thread("far", {
          title: "Later",
          workGroup: { peers: [{ environmentId: STUDIO, threadId: "brief" }] },
        }),
      ],
      { environmentId: LAPTOP },
    );
    host.leaveFront();
    await eventually(async () => expect(await kept()).toContain("Later"));
    expect(await kept()).not.toMatch(/private words|brief/u);
  });

  it("goes with the plan another chat carries out, and with the worktree it left", async () => {
    const plan = { threadId: "brief", planId: "plan-1" };
    host.sync(
      [
        thread("brief", { ...temporary, title: SECRET, worktreeId: "w-brief" }),
        thread("one", { latestTurn: { ...running("one").latestTurn, sourceProposedPlan: plan } }),
      ],
      { worktrees: [WORKTREE] },
    );
    await saved(["one"]);
    expect(await kept()).not.toMatch(/private words|brief/u);
    host.sync([thread("one", { title: "Later" })], { worktrees: [WORKTREE] });
    host.leaveFront();
    await eventually(async () => expect(await kept()).toContain("Later"));
    expect(await kept()).not.toMatch(/private words|brief/u);
  });

  it("is saved like any other once it is kept", async () => {
    host.sync([thread("one"), thread("brief", { ...temporary })]);
    await saved(["one"]);
    host.sync([thread("one"), thread("brief")]);
    await saved(["one", "brief"]);
  });
});

describe("what is saved of a chat", () => {
  it("holds no message that waits in its queue", async () => {
    host.sync([
      thread("a", {
        followUpQueueSummary: {
          count: 2,
          hold: null,
          headStatus: "queued",
          headPreview: SECRET,
        },
      }),
    ]);
    await saved(["a"]);
    expect(await kept()).not.toContain(SECRET);
  });
});

describe("what is saved of a machine", () => {
  const twoMachines = async () => {
    await host.pairMachine(LAPTOP, "Laptop");
    host.sync(day());
    host.sync([thread("far-host"), thread("far-one", startedBy("far-host"))], {
      environmentId: LAPTOP,
    });
    openList();
    await host.run("toggleWorkGroup", { rowId: groupId("host") });
    await host.run("toggleWorkGroup", { rowId: `group:${rowId("far-host", LAPTOP)}` });
    await saved(["host", "one", "two", "alone", "over"]);
    await saved(["far-host", "far-one"], LAPTOP);
    await eventually(() =>
      expect(host.storage.get("ryco.home.groupChoices.v1")).toMatch(/far-host/u),
    );
  };
  const onlyStudioIsLeft = async () => {
    await eventually(async () => {
      const left = await kept();
      expect(left).not.toMatch(/far-host|far-one|Chat far/u);
      expect(left).toContain("Chat alone");
      expect(left).toContain(groupId("host"));
    });
  };

  it("goes when the person forgets it, also with a change waiting to be written", async () => {
    await twoMachines();
    host.sync([thread("far-host", { title: "Chat far away" }), thread("far-one")], {
      environmentId: LAPTOP,
    });
    await host.core.environmentActions.removeSavedEnvironment(LAPTOP);
    await onlyStudioIsLeft();
    // Leaving the app writes at once what still waited.
    host.sync([...day(), thread("later")]);
    host.leaveFront();
    await saved(["host", "one", "two", "alone", "over", "later"]);
    await onlyStudioIsLeft();
  });

  it("goes when its cache is cleared", async () => {
    await twoMachines();
    host.goOffline(LAPTOP);
    await host.core.savedContent.clearEnvironment(LAPTOP);
    await onlyStudioIsLeft();
    expect(ids(openList())).not.toContain(rowId("far-host", LAPTOP));
  });

  it("goes when it is no longer paired at the next start", async () => {
    await twoMachines();
    host.core.registry.catalog.registryStore.getState().remove(LAPTOP);
    await relaunch();
    await eventually(async () => expect(await savedChats(LAPTOP)).toEqual([]));
    expect(await savedChats()).toHaveLength(5);
  });

  it("stays when the list of machines could not be read", async () => {
    await twoMachines();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { storage, clientCache } = host;
    host.dispose();
    const unreadable = new Map(storage);
    const get = unreadable.get.bind(unreadable);
    unreadable.get = (key) => {
      if (key.includes("savedEnvironments")) throw new Error("It could not be read.");
      return get(key);
    };
    host = await startChatsHost(unreadable, clientCache);
    await host.launched();
    expect(await savedChats()).toHaveLength(5);
    expect(await savedChats(LAPTOP)).toHaveLength(2);
  });

  it("is dropped with what the screens keep beside the database", async () => {
    await twoMachines();
    await purgeEnvironmentDeviceData(STUDIO);
    await eventually(() =>
      expect(host.storage.get("ryco.home.groupChoices.v1")).not.toMatch(/"group:studio/u),
    );
    expect(host.storage.get("ryco.home.groupChoices.v1")).toMatch(/far-host/u);
  });
});
