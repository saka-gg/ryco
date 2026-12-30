import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import type { EnvironmentId, LocalTask } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  LAPTOP,
  project,
  running,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { createTestClientCache } from "../../../test/support/clientCache.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { createFakeTaskNode, dueIn, localTask } from "../../../test/support/fakeTaskNode.ts";
import type { composerContract } from "../composer/contract.ts";
import { composerFeature } from "../composer/feature.ts";
import { tasksContract } from "./contract.ts";
import { tasksFeature } from "./feature.ts";
import { dismissTaskUndo, taskUndoNotices } from "./model/taskUndo.ts";
import { TASKS_TAB_STATE_KEY } from "./model/tasksMachinesModel.ts";

type Questions = (typeof composerContract)["topics"]["questions"];
type Host = Awaited<ReturnType<typeof boot>>;
type Node = ReturnType<typeof createFakeTaskNode>;

let host: Host;
let node: Node;

const boot = (
  on: Node,
  options: {
    readonly storage?: Map<string, string>;
    readonly clientCache?: ReturnType<typeof createTestClientCache>;
  } = {},
) =>
  startMachinesHost(tasksContract, tasksFeature, {
    ...options,
    others: (core) => [composerFeature(core)],
    start: (core) => core.tasks.start(),
    api: { server: on.server },
  });

const pair = (on: Host, environmentId: EnvironmentId, label: string) =>
  on.addMachine(environmentId, label, "owner", (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: {
        ...config.environment.capabilities,
        localTasks: true,
        localTaskAssignees: true,
        localTaskThreadGroups: true,
      },
    },
  }));

const PROJECTS = { projects: [project("ryco", "ryco"), project("site", "site")] };

/** The person's machine with these tasks, and its chats. */
async function begin(
  tasks: ReadonlyArray<LocalTask>,
  threads: ReadonlyArray<Record<string, unknown>> = [],
) {
  node = createFakeTaskNode(tasks);
  host = await boot(node);
  pair(host, STUDIO, "Mac Studio");
  host.sync(threads, PROJECTS);
}

beforeEach(() => {
  useLocalTasksStore.setState(useLocalTasksStore.getInitialState(), true);
  const notice = taskUndoNotices.read();
  if (notice) dismissTaskUndo(notice.id);
});
afterEach(() => host.dispose());

const run = async (command: Parameters<Host["run"]>[0], payload: Record<string, unknown> = {}) => {
  const answer = await host.run(command, payload);
  expect(answer.error).toBeUndefined();
  return answer.value;
};

/** The list, once every machine answered. */
async function openList() {
  const topic = host.open("list", {});
  await run("setFocused", { focused: true });
  const state = () => topic.read().state;
  const rows = () => topic.read().lists.rows;
  await eventually(() => expect(state().loading).toBe(false));
  return {
    topic,
    state,
    rows,
    row: (title: string) => {
      const row = rows().find(({ content }) => "title" in content && content.title === title);
      if (!row) throw new Error(`No row "${title}".`);
      return row;
    },
    /** "# Today 2", "  Fix it", "+ Show 1 more". */
    outline: () =>
      rows().map(({ content }) => {
        switch (content.kind) {
          case "heading":
            return `# ${content.title} ${content.count}`;
          case "more":
            return `+ ${content.label}`;
          default:
            return `  ${content.title}`;
        }
      }),
  };
}

async function openTask(taskId: string, environmentId: string = STUDIO) {
  const target = { environmentId, taskId };
  const topic = host.open("detail", target);
  await eventually(() => expect(topic.read().state.task).not.toBeNull());
  return {
    topic,
    lists: () => topic.read().lists,
    task: () => {
      const { task } = topic.read().state;
      if (!task) throw new Error("The sheet shows no task.");
      return task;
    },
    run: (command: Parameters<Host["run"]>[0], payload: Record<string, unknown> = {}) =>
      run(command, { ...target, ...payload }),
  };
}

/** Answers what the app asks with one of its choices. */
async function answer(choice: string) {
  const topic = host.openTopic<Questions>("composer.questions", {});
  const asked = await eventually(() => {
    const question = topic.read().lists.open[0];
    if (!question) throw new Error("Nothing was asked.");
    return question;
  });
  await host.runCommand("composer.answerQuestion", { id: asked.id, choice });
  topic.close();
  return asked;
}

const notice = () => host.open("undo", {}).read().state.notice;

describe("the words", () => {
  it("follow the language", async () => {
    await begin([]);
    const words = host.open("words", {});
    expect(words.read().state).toMatchObject({ newTask: "New task", due: "Due" });
    await i18n.select(resolveLocaleSelection("de", []));
    await eventually(() => expect(words.read().state).toMatchObject({ newTask: "Neue Aufgabe" }));
    await i18n.select(resolveLocaleSelection("en", []));
  });
});

describe("in German", () => {
  beforeEach(() => i18n.select(resolveLocaleSelection("de", [])));
  afterEach(() => i18n.select(resolveLocaleSelection("en", [])));

  it("says what a row, its undo and its delete question say", async () => {
    await begin(
      [
        localTask("a", {
          title: "Login reparieren",
          dueAt: dueIn(1),
          links: [
            { kind: "thread", threadId: "t1" },
            { kind: "thread", threadId: "t2" },
          ],
        }),
      ],
      [thread("t1", { title: "One" }), thread("t2", { title: "Two" })],
    );
    const list = await openList();
    await eventually(() =>
      expect(list.row("Login reparieren").content).toMatchObject({
        due: { label: "Morgen fällig" },
        chips: [{ kind: "chats", label: "2 Chats" }],
      }),
    );
    await run("setRowDue", { rowId: list.row("Login reparieren").id, choice: "none" });
    expect(notice()).toMatchObject({ message: "Fälligkeit entfernt", undoLabel: "Rückgängig" });
    const target = { environmentId: STUDIO, taskId: "a" };
    await run("setDone", { ...target, done: true });
    expect(notice()).toMatchObject({ message: "„Login reparieren“ erledigt" });
    const kept = run("remove", target);
    expect(await answer("cancel")).toMatchObject({
      title: "Aufgabe löschen?",
      choices: [{ label: "Löschen" }, { label: "Abbrechen" }],
    });
    expect(await kept).toEqual({ removed: false });
  });

  it("names links, a group and what went wrong", async () => {
    await begin([
      localTask("a", {
        threadGroup: "pinned",
        links: [
          { kind: "pr", number: 7 },
          { kind: "workItem", provider: "linear", key: "ENG-1" },
          { kind: "thread", threadId: "gone" },
        ],
      }),
    ]);
    const sheet = await openTask("a");
    expect(sheet.lists().links).toMatchObject([
      { label: "#7", detail: "Pull Request #7" },
      { label: "ENG-1", detail: "Linear ENG-1" },
      { label: "Verknüpfter Chat", detail: "Chat" },
    ]);
    expect(sheet.lists().chats).toMatchObject([
      { title: "Verknüpfter Chat", status: { label: "Nicht mehr da" } },
    ]);
    await sheet.run("addLink", { kind: "paste", text: "hallo" });
    expect(await answer("ok")).toMatchObject({ title: "Kein Link" });
    await sheet.run("addFiles", {
      files: [{ reference: "one", name: "plan.pdf", mimeType: "application/pdf", sizeBytes: 3 }],
    });
    expect(await answer("ok")).toMatchObject({
      title: "Einige Dateien wurden nicht hinzugefügt",
      message: expect.stringContaining("„plan.pdf“ kann nicht angehängt werden"),
    });
    const list = await openList();
    await run("selectMode", { mode: "groups" });
    await eventually(() =>
      expect(list.rows().map(({ content }) => content)).toMatchObject([
        { kind: "group", info: "Angeheftet · Mac Studio · 1 Chat · 1 nicht verfügbar" },
      ]),
    );
  });
});

describe("the list", () => {
  it("files every machine's tasks by due day, most pressing first", async () => {
    await begin(
      [
        localTask("late", { title: "Late", dueAt: dueIn(-1) }),
        localTask("now", {
          title: "Now",
          dueAt: dueIn(0),
          priority: "urgent",
          projectId: "ryco",
          links: [
            { kind: "pr", number: 12 },
            { kind: "issue", number: 3 },
            { kind: "branch", name: "main" },
            { kind: "url", url: "https://example.com/a" },
            { kind: "url", url: "https://example.com/b" },
            { kind: "thread", threadId: "t1" },
          ],
        }),
        localTask("later", { title: "Later", dueAt: dueIn(30) }),
        localTask("some", { title: "Some day" }),
        ...["a", "b", "c", "d"].map((id) =>
          localTask(`done-${id}`, { title: `Done ${id}`, state: "done", status: "done" }),
        ),
      ],
      [thread("t1", running("t1"))],
    );
    const list = await openList();
    expect(list.outline()).toEqual([
      "# Today 2",
      "  Late",
      "  Now",
      "# Upcoming 1",
      "  Later",
      "# No date 1",
      "  Some day",
      "# Done 4",
      ...list.outline().slice(8, 11),
      "+ Show 1 more",
    ]);
    expect(list.row("Late").content).toMatchObject({
      due: { label: "Overdue", tone: "overdue" },
      button: { label: "Start", starts: { environmentId: STUDIO, taskId: "late" }, opens: null },
      isFirst: true,
      isLast: false,
      readOnly: false,
    });
    expect(list.row("Now").content).toMatchObject({
      priority: { mark: "!!", isUrgent: true },
      place: "ryco",
      due: { label: "Due today", tone: "soon" },
      status: { label: "Running", tone: "running" },
      button: { label: "Chat", opens: { environmentId: STUDIO, threadId: "t1" }, starts: null },
      moreChips: "+2",
      accessibilityLabel: "Now, urgent, Due today, ryco, Running",
    });
    expect(list.row("Some day").content).toMatchObject({ button: null, due: null, place: "" });
    await run("toggleAllDone");
    await eventually(() => expect(list.outline().at(-1)).toBe("+ Show fewer"));
  });

  it("narrows to a machine, a project and a search", async () => {
    await begin([
      localTask("a", { title: "Fix the login", projectId: "ryco" }),
      localTask("b", { title: "New page", notes: "with a login" }),
    ]);
    pair(host, LAPTOP, "MacBook");
    host.sync([], { environmentId: LAPTOP, projects: [project("notes", "notes")] });
    const list = await openList();
    // Both machines of the test answer alike.
    await eventually(() => expect(list.outline()[0]).toBe("# No date 4"));
    expect(list.state()).toMatchObject({
      pickerTitle: "Show tasks from",
      selectedMachineId: null,
      searchPlaceholder: "Title, notes, links",
      projectFilterLabel: "Filter by project",
    });
    expect(list.state().projects).toEqual([
      { id: `${STUDIO}:ryco`, title: "ryco", machine: "Mac Studio" },
      { id: `${STUDIO}:site`, title: "site", machine: "Mac Studio" },
      { id: `${LAPTOP}:notes`, title: "notes", machine: "MacBook" },
    ]);
    const wide = list.state().listKey;

    await run("selectProject", { projectId: `${STUDIO}:ryco` });
    await eventually(() => expect(list.outline()).toEqual(["# No date 1", "  Fix the login"]));
    expect(list.state()).toMatchObject({
      selectedMachineId: STUDIO,
      selectedProjectId: `${STUDIO}:ryco`,
      projectFilterLabel: "Project filter, ryco",
    });
    expect(list.state().listKey).not.toBe(wide);
    expect(JSON.parse(host.storage.get(TASKS_TAB_STATE_KEY) ?? "")).toMatchObject({
      environmentId: STUDIO,
      projectId: "ryco",
    });

    await run("selectProject", { projectId: null });
    await run("search", { query: "page" });
    await eventually(() => expect(list.outline()).toEqual(["# No date 1", "  New page"]));
    await run("search", { query: "nothing like it" });
    await eventually(() =>
      expect(list.state().empty).toMatchObject({ title: "No results", action: null }),
    );
    await run("search", { query: null });
    await run("selectMachine", { machineId: null });
    await eventually(() => expect(list.outline()[0]).toBe("# No date 4"));
  });

  it("keeps a checked task in place for a moment, then moves it with an Undo", async () => {
    await begin([localTask("a", { title: "Fix the login" })]);
    const list = await openList();
    await run("toggleRow", { rowId: list.row("Fix the login").id });
    await eventually(() =>
      expect(list.row("Fix the login").content).toMatchObject({
        checked: true,
        done: false,
        checkLabel: "Reopen Fix the login",
      }),
    );
    await eventually(() => expect(list.outline()[0]).toBe("# Done 1"));
    await eventually(() => expect(node.read("a").state).toBe("done"));
    const offered = notice();
    expect(offered).toMatchObject({ message: "Completed “Fix the login”", undoLabel: "Undo" });
    await run("undo", { noticeId: offered?.id });
    await eventually(() => expect(node.read("a").state).toBe("todo"));
    expect(notice()).toBeNull();
  });

  it("takes the Undo away unused, and never a newer one", async () => {
    await begin([localTask("a", { title: "Fix the login" })]);
    const list = await openList();
    await run("toggleRow", { rowId: list.row("Fix the login").id });
    await eventually(() => expect(notice()).not.toBeNull());
    const id = notice()?.id ?? 0;
    await run("dismissUndo", { noticeId: id - 1 });
    expect(notice()?.id).toBe(id);
    await run("dismissUndo", { noticeId: id });
    expect(notice()).toBeNull();
    expect(node.read("a").state).toBe("done");
  });

  it("sends a check that is still settling when the list goes away", async () => {
    await begin([localTask("a", { title: "Fix the login" })]);
    const list = await openList();
    await run("toggleRow", { rowId: list.row("Fix the login").id });
    list.topic.close();
    await eventually(() => expect(node.read("a").state).toBe("done"));
  });

  it("moves a due day from the row and deletes only when told so", async () => {
    await begin([localTask("a", { title: "Fix the login" })]);
    const list = await openList();
    expect(list.state().dueChoices.map(({ title }) => title)).toEqual([
      "Today",
      "Tomorrow",
      "Next week",
      "No date",
    ]);
    await run("setRowDue", { rowId: list.row("Fix the login").id, choice: "Tomorrow" });
    await eventually(() => expect(node.read("a").dueAt).toBe(dueIn(1)));
    expect(notice()).toMatchObject({ message: "Due date changed" });

    const target = { environmentId: STUDIO, taskId: "a" };
    const kept = run("remove", target);
    expect(await answer("cancel")).toMatchObject({ title: "Delete this task?" });
    expect(await kept).toEqual({ removed: false });
    const removed = run("remove", target);
    await answer("confirm");
    expect(await removed).toEqual({ removed: true });
    await eventually(() => expect(node.tasks.size).toBe(0));
    await eventually(() =>
      expect(list.state().empty).toMatchObject({
        title: "No tasks yet",
        action: { kind: "add", label: "Add task" },
      }),
    );
  });

  it("shows a machine's last tasks while it is away, and changes none", async () => {
    await begin([localTask("a", { title: "Fix the login" })]);
    const list = await openList();
    host.goOffline(STUDIO);
    await eventually(() =>
      expect(list.row("Fix the login").content).toMatchObject({ readOnly: true, place: "Offline" }),
    );
    expect(list.state()).toMatchObject({
      canAdd: false,
      offlineNotice: expect.stringContaining("Mac Studio is offline."),
    });
    await run("toggleRow", { rowId: list.row("Fix the login").id });
    await run("setRowDue", { rowId: list.row("Fix the login").id, choice: "Today" });
    await settle();
    expect(list.row("Fix the login").content).toMatchObject({ checked: false, due: null });
    expect(node.server.updateLocalTask).not.toHaveBeenCalled();
  });

  it("shows the tasks of the last visit before the machine is back", async () => {
    const clientCache = createTestClientCache();
    const storage = new Map<string, string>();
    node = createFakeTaskNode([localTask("a", { title: "Fix the login" })]);
    host = await boot(node, { clientCache, storage });
    pair(host, STUDIO, "Mac Studio");
    host.sync([], PROJECTS);
    await openList();
    const copies = async () =>
      clientCache.getAllAsync("SELECT 1 FROM saved_queries WHERE query_key = ?", ["tasks.list"]);
    await eventually(async () => expect(await copies()).toHaveLength(1));
    host.dispose();
    useLocalTasksStore.setState(useLocalTasksStore.getInitialState(), true);

    host = await boot(node, { clientCache, storage });
    pair(host, STUDIO, "Mac Studio");
    host.setConnected(STUDIO, false);
    const topic = host.open("list", {});
    await eventually(() =>
      expect(topic.read().lists.rows[1]?.content).toMatchObject({
        title: "Fix the login",
        readOnly: true,
        place: expect.stringMatching(/^Saved /u),
      }),
    );
    // Forgetting the machine takes its copy along.
    host.core.tasks.forgetEnvironment(STUDIO);
    await eventually(async () => expect(await copies()).toHaveLength(0));
  });

  it("says that it needs a machine", async () => {
    host = await boot(createFakeTaskNode());
    const topic = host.open("list", {});
    await eventually(() =>
      expect(topic.read().state).toMatchObject({
        modes: [],
        canAdd: false,
        empty: { title: "No machine with tasks" },
      }),
    );
  });

  it("groups the chats of a task, one group open at a time", async () => {
    await begin(
      [
        localTask("a", {
          title: "Login",
          threadGroup: "listed",
          links: [
            { kind: "thread", threadId: "t1" },
            { kind: "thread", threadId: "gone" },
          ],
        }),
        localTask("b", { title: "Pages", threadGroup: "pinned" }),
        localTask("c", { title: "No group" }),
      ],
      [thread("t1", { title: "Fix it" })],
    );
    const list = await openList();
    await run("selectMode", { mode: "groups" });
    await eventually(() => expect(list.outline()).toEqual(["  Pages", "  Login"]));
    expect(list.state().searchPlaceholder).toBe("Group or thread name");
    await run("toggleGroup", { rowId: list.row("Pages").id });
    await eventually(() =>
      expect(list.row("Pages").content).toMatchObject({
        expanded: true,
        emptyNote: "No linked threads yet.",
        pinLabel: "Unpin group",
      }),
    );
    await run("toggleGroup", { rowId: list.row("Login").id });
    await eventually(() =>
      expect(list.outline()).toEqual(["  Pages", "  Login", "  Fix it", "  Unavailable thread"]),
    );
    expect(list.row("Login").content).toMatchObject({
      info: "Mac Studio · 2 threads · 1 unavailable",
    });
    expect(await run("openMember", { rowId: list.row("Fix it").id })).toEqual({
      chat: { environmentId: STUDIO, threadId: "t1" },
    });
    expect(await run("openMember", { rowId: list.row("Unavailable thread").id })).toEqual({
      chat: null,
    });
    await run("togglePinned", { rowId: list.row("Login").id });
    await eventually(() => expect(node.read("a").threadGroup).toBe("pinned"));
  });
});

describe("a task's sheet", () => {
  it("saves notes a moment after typing and a title when it is left", async () => {
    await begin([localTask("a", { title: "Fix the login" })]);
    const sheet = await openTask("a");
    await sheet.run("write", { field: "notes", text: "Use the" });
    await sheet.run("write", { field: "notes", text: "Use the new form" });
    await eventually(() => expect(node.read("a").notes).toBe("Use the new form"));
    expect(node.server.updateLocalTask).toHaveBeenCalledTimes(1);

    await sheet.run("write", { field: "title", text: "  Fix   the form " });
    expect(sheet.task().title).toBe("Fix the login");
    expect(await sheet.run("endEditing", { field: "title" })).toEqual({ text: "Fix the form" });
    await eventually(() => expect(node.read("a").title).toBe("Fix the form"));
    // A blank title is none: the last one stays.
    await sheet.run("write", { field: "title", text: "  " });
    expect(await sheet.run("endEditing", { field: "title" })).toEqual({ text: "Fix the form" });
  });

  it("saves typed notes again when their first save failed", async () => {
    await begin([localTask("a", { notes: "Old" })]);
    const sheet = await openTask("a");
    node.server.updateLocalTask.mockRejectedValueOnce(new Error("Away."));
    await sheet.run("write", { field: "notes", text: "New" });
    await eventually(() => expect(node.server.updateLocalTask).toHaveBeenCalledTimes(1));
    expect(await answer("ok")).toMatchObject({ title: "Couldn’t save the task" });
    // It stays in the field.
    await eventually(() => expect(sheet.task()).toMatchObject({ notes: "New", saving: false }));
    expect(await sheet.run("endEditing", { field: "notes" })).toEqual({ text: "New" });
    await eventually(() => expect(node.read("a").notes).toBe("New"));
  });

  it("keeps text its machine could not take after the sheet closed, and saves it later", async () => {
    await begin([localTask("a", { notes: "Old", title: "Old title" })]);
    const sheet = await openTask("a");
    await sheet.run("write", { field: "notes", text: "Typed on the train" });
    await sheet.run("write", { field: "title", text: "New title" });
    host.goOffline(STUDIO);
    sheet.topic.close();
    expect(await answer("ok")).toMatchObject({ title: "Couldn’t save the task" });
    await settle();
    // It is there again when the sheet is.
    const again = await openTask("a");
    expect(again.task()).toMatchObject({ notes: "Typed on the train", title: "New title" });
    expect(again.task().readOnly).not.toBeNull();
    again.topic.close();
    await settle();
    expect(node.read("a")).toMatchObject({ notes: "Old", title: "Old title" });
    // Nobody looks when the machine comes back.
    host.setConnected(STUDIO, true);
    host.sync([], PROJECTS);
    await eventually(() =>
      expect(node.read("a")).toMatchObject({ notes: "Typed on the train", title: "New title" }),
    );
    // From then on it is the machine's text that counts.
    await settle();
    const theirs = { ...node.read("a"), notes: "Theirs", revision: node.read("a").revision + 1 };
    node.tasks.set("a", theirs);
    useLocalTasksStore.getState().applyTask(STUDIO, theirs);
    expect((await openTask("a")).task().notes).toBe("Theirs");
  });

  it("does not hold on to newer text when only the text before it failed", async () => {
    await begin([localTask("a", { notes: "Old" })]);
    const sheet = await openTask("a");
    let refuse = () => {};
    const road = new Promise<never>((_, reject) => (refuse = () => reject(new Error("Away."))));
    node.server.updateLocalTask.mockImplementationOnce(() => road);
    await sheet.run("write", { field: "notes", text: "First" });
    await sheet.run("endEditing", { field: "notes" });
    await eventually(() => expect(node.server.updateLocalTask).toHaveBeenCalledTimes(1));
    await sheet.run("write", { field: "notes", text: "Second" });
    await sheet.run("endEditing", { field: "notes" });
    refuse();
    expect(await answer("ok")).toMatchObject({ title: "Couldn’t save the task" });
    await eventually(() => expect(node.read("a").notes).toBe("Second"));
    await eventually(() => expect(sheet.task().saving).toBe(false));
    const theirs = { ...node.read("a"), notes: "Theirs", revision: node.read("a").revision + 1 };
    node.tasks.set("a", theirs);
    useLocalTasksStore.getState().applyTask(STUDIO, theirs);
    expect(await sheet.run("endEditing", { field: "notes" })).toEqual({ text: "Theirs" });
    sheet.topic.close();
    await settle();
    expect(node.read("a").notes).toBe("Theirs");
  });

  it("keeps what was typed when the machine goes away, and saves it when it is back", async () => {
    await begin([localTask("a", { notes: "Old" })]);
    const sheet = await openTask("a");
    await sheet.run("write", { field: "notes", text: "New" });
    host.goOffline(STUDIO);
    // The field closes with the machine.
    expect(await sheet.run("endEditing", { field: "notes" })).toEqual({ text: "New" });
    expect(await answer("ok")).toMatchObject({ title: "Couldn’t save the task" });
    await eventually(() => expect(sheet.task().readOnly).not.toBeNull());
    expect(sheet.task().notes).toBe("New");
    expect(node.read("a").notes).toBe("Old");
    host.setConnected(STUDIO, true);
    host.sync([], PROJECTS);
    await eventually(() => expect(node.read("a").notes).toBe("New"));
  });

  it("never writes old text over a later edit from elsewhere", async () => {
    await begin([localTask("a", { notes: "Old" })]);
    const sheet = await openTask("a");
    await sheet.run("write", { field: "notes", text: "Mine" });
    await eventually(() => expect(node.read("a").notes).toBe("Mine"));
    await eventually(() => expect(sheet.task().saving).toBe(false));
    const theirs = { ...node.read("a"), notes: "Theirs", revision: node.read("a").revision + 1 };
    node.tasks.set("a", theirs);
    useLocalTasksStore.getState().applyTask(STUDIO, theirs);
    expect(await sheet.run("endEditing", { field: "notes" })).toEqual({ text: "Theirs" });
    sheet.topic.close();
    await settle();
    expect(node.read("a").notes).toBe("Theirs");
  });

  it("cuts a title the machine would refuse, and never in the middle of an emoji", async () => {
    await begin([localTask("a")]);
    const sheet = await openTask("a");
    expect(sheet.task().titleMaxLength).toBe(500);
    await sheet.run("write", { field: "title", text: `${"x".repeat(499)}😀` });
    await sheet.run("endEditing", { field: "title" });
    await eventually(() => expect(node.read("a").title).toBe("x".repeat(499)));
  });

  it("keeps a priority chosen while the notes are on their way", async () => {
    await begin([localTask("a", { notes: "Old" })]);
    const sheet = await openTask("a");
    const save = node.server.updateLocalTask.getMockImplementation()!;
    let arrive = () => {};
    const road = new Promise<void>((resolve) => (arrive = resolve));
    node.server.updateLocalTask.mockImplementationOnce(async (input) => {
      await road;
      return save(input);
    });
    await sheet.run("write", { field: "notes", text: "New" });
    await eventually(() => expect(node.server.updateLocalTask).toHaveBeenCalledTimes(1));
    await sheet.run("setPriority", { priority: "urgent" });
    await eventually(() =>
      expect(sheet.task()).toMatchObject({ priority: "urgent", notes: "New" }),
    );
    arrive();
    await eventually(() =>
      expect(node.read("a")).toMatchObject({ priority: "urgent", notes: "New" }),
    );
    await eventually(() => expect(sheet.task().saving).toBe(false));
    expect(sheet.task().priority).toBe("urgent");
  });

  it("saves what is being typed when it closes", async () => {
    await begin([localTask("a", { title: "Fix the login" })]);
    const sheet = await openTask("a");
    await sheet.run("write", { field: "title", text: "Fix the form" });
    await sheet.run("write", { field: "notes", text: "Soon" });
    sheet.topic.close();
    await eventually(() =>
      expect(node.read("a")).toMatchObject({ title: "Fix the form", notes: "Soon" }),
    );
  });

  it("changes the details", async () => {
    await begin([localTask("a")]);
    const sheet = await openTask("a");
    expect(sheet.task().due.choices.map(({ id }) => id)).toEqual([
      "Today",
      "Tomorrow",
      "Next week",
    ]);
    await sheet.run("setPriority", { priority: "high" });
    await sheet.run("setDueDay", { year: 2031, month: 5, day: 9 });
    await eventually(() =>
      expect(sheet.task()).toMatchObject({
        priority: "high",
        due: { day: { year: 2031, month: 5, day: 9 } },
      }),
    );
    expect(sheet.task().due.choices.at(-1)).toMatchObject({ id: "none", title: "No date" });
    await sheet.run("setDue", { choice: "none" });
    await sheet.run("setProject", { project: "site" });
    await eventually(() =>
      expect(sheet.task()).toMatchObject({
        due: { label: "No date", day: null },
        project: { label: "site", locked: null },
      }),
    );
    await sheet.run("setDone", { done: true });
    await eventually(() =>
      expect(sheet.task()).toMatchObject({
        done: true,
        canStart: false,
        hint: "Reopen the task to start a chat for it.",
      }),
    );
    await eventually(() =>
      expect(node.read("a")).toMatchObject({ priority: "high", dueAt: null, state: "done" }),
    );
  });

  it("saves an assignee only for the task it was opened on", async () => {
    await begin([localTask("a")]);
    const sheet = await openTask("a");
    await eventually(() =>
      expect(sheet.task().assignee).toMatchObject({ label: "Unassigned", canEdit: true }),
    );
    await sheet.run("editAssignee");
    await eventually(() =>
      expect(sheet.task().assignee?.edit).toMatchObject({ canSave: true, canClear: false }),
    );
    await sheet.run("saveAssignee", { text: "Design" });
    await eventually(() =>
      expect(sheet.task().assignee).toMatchObject({ label: "Design", edit: null }),
    );

    await sheet.run("editAssignee");
    await sheet.run("setPriority", { priority: "low" });
    await eventually(() =>
      expect(sheet.task().assignee?.edit).toMatchObject({
        canSave: false,
        problem: expect.stringContaining("This task changed or reconnected."),
      }),
    );
    await sheet.run("saveAssignee", { text: "Nobody" });
    await sheet.run("cancelAssignee");
    await eventually(() => expect(sheet.task().assignee?.edit).toBeNull());
    expect(node.read("a").assignee).toBe("Design");
  });

  it("adds, opens and removes links", async () => {
    await begin([localTask("a")], [thread("t1", { title: "Fix it" })]);
    const sheet = await openTask("a");
    expect(sheet.task().linkPrompts.map(({ menu }) => menu)).toEqual([
      "Paste a URL or key",
      "A branch",
    ]);
    expect(sheet.task().linkableChats).toEqual([{ id: "t1", title: "Fix it" }]);
    await sheet.run("addLink", { kind: "paste", text: "https://github.com/acme/shop/pull/7" });
    await sheet.run("addLink", { kind: "branch", text: "feat/login" });
    await sheet.run("linkChat", { chatId: "t1" });
    await eventually(() =>
      expect(sheet.lists().links).toMatchObject([
        { kind: "pr", url: "https://github.com/acme/shop/pull/7", chat: null },
        { kind: "branch", label: "feat/login", url: null, chat: null },
        { kind: "thread", label: "Fix it", chat: { environmentId: STUDIO, threadId: "t1" } },
      ]),
    );
    expect(sheet.lists().chats).toMatchObject([{ title: "Fix it", linked: true }]);
    expect(sheet.task()).toMatchObject({ opens: { threadId: "t1" }, chatsTitle: "Chat" });
    await sheet.run("removeLink", { linkId: sheet.lists().links[1]?.id });
    await eventually(() =>
      expect(node.read("a").links.map(({ kind }) => kind)).toEqual(["pr", "thread"]),
    );

    await sheet.run("addLink", { kind: "paste", text: "hello" });
    expect(await answer("ok")).toMatchObject({ title: "Not a link" });
    await sheet.run("addLink", { kind: "branch", text: "two words" });
    expect(await answer("ok")).toMatchObject({ title: "Not a branch name" });
  });

  it("adds images to a machine without uploads and refuses other files there", async () => {
    await begin([localTask("a")]);
    vi.spyOn(host.core.platform.attachmentFiles, "readDataUrl").mockResolvedValue(
      "data:image/png;base64,AAAA",
    );
    const sheet = await openTask("a");
    expect(sheet.task()).toMatchObject({ acceptsFiles: false, freeFileSlots: 20 });
    await sheet.run("addFiles", {
      files: [
        { reference: "one", name: "shot.png", mimeType: "image/png", sizeBytes: 3 },
        { reference: "two", name: "plan.pdf", mimeType: "application/pdf", sizeBytes: 3 },
      ],
    });
    expect(await answer("ok")).toMatchObject({
      title: "Some files were not added",
      message: expect.stringContaining("'plan.pdf'"),
    });
    await eventually(() =>
      expect(sheet.lists().files).toMatchObject([
        { id: "file-1", name: "shot.png", detail: "3 B", state: "image" },
      ]),
    );
    expect(node.server.addLocalTaskFile).toHaveBeenCalledWith(
      expect.objectContaining({ dataUrl: "data:image/png;base64,AAAA" }),
    );
    const removed = sheet.run("removeFile", { fileId: "file-1" });
    expect(await answer("confirm")).toMatchObject({ title: "Remove this file?" });
    await removed;
    await eventually(() => expect(sheet.lists().files).toEqual([]));
  });

  it("keeps a file that did not arrive, with the reason, until it is dismissed", async () => {
    await begin([localTask("a")]);
    const sheet = await openTask("a");
    await sheet.run("addFiles", {
      files: [{ reference: "one", name: "shot.png", mimeType: "image/png", sizeBytes: 3 }],
    });
    await eventually(() =>
      expect(sheet.lists().files).toMatchObject([
        { state: "failed", detail: "No files.", removeLabel: "Dismiss shot.png" },
      ]),
    );
    await sheet.run("removeFile", { fileId: sheet.lists().files[0]?.id });
    await eventually(() => expect(sheet.lists().files).toEqual([]));
  });

  it("puts the chats of a task in a group and orders them", async () => {
    await begin(
      [localTask("a", { links: [{ kind: "thread", threadId: "t1" }] })],
      [thread("t1", { title: "One" }), thread("t2", { title: "Two" })],
    );
    const sheet = await openTask("a");
    await eventually(() => expect(sheet.task().group).toMatchObject({ choice: "off" }));
    await sheet.run("setThreadGroup", { choice: "listed" });
    await eventually(() =>
      expect(sheet.task().group).toMatchObject({
        choice: "listed",
        canEdit: true,
        editorLabel: "Manage threads",
        editor: null,
      }),
    );
    await sheet.run("toggleGroupEditor");
    await eventually(() =>
      expect(sheet.lists()).toMatchObject({
        groupMembers: [{ title: "One", canMoveUp: false, canMoveDown: false }],
        groupSuggestions: [{ title: "Two", accessibilityLabel: "Link Two from Mac Studio" }],
      }),
    );
    await sheet.run("editGroup", { id: sheet.lists().groupSuggestions[0]?.id, edit: "add" });
    await eventually(() => expect(sheet.lists().groupMembers).toHaveLength(2));
    await eventually(() => expect(sheet.task().group?.canEdit).toBe(true));
    await sheet.run("editGroup", { id: sheet.lists().groupMembers[1]?.id, edit: "up" });
    await eventually(() =>
      expect(sheet.lists().groupMembers.map(({ title }) => title)).toEqual(["Two", "One"]),
    );
    await sheet.run("searchGroupThreads", { query: "nothing" });
    await eventually(() =>
      expect(sheet.task().group?.editor?.emptyNote).toBe("No other matching threads."),
    );
  });

  it("starts a chat with what was just typed", async () => {
    await begin([localTask("a", { projectId: "ryco" })]);
    const sheet = await openTask("a");
    await sheet.run("write", { field: "notes", text: "Carefully" });
    expect(await sheet.run("startChat")).toEqual({
      start: { environmentId: STUDIO, taskId: "a", projectId: "ryco" },
    });
    await eventually(() => expect(node.read("a").notes).toBe("Carefully"));
  });

  it("says why a task cannot change, and when it is gone", async () => {
    await begin([localTask("a")]);
    const sheet = await openTask("a");
    host.goOffline(STUDIO);
    await eventually(() =>
      expect(sheet.task()).toMatchObject({
        readOnly: "Mac Studio is offline. Changes are available when it reconnects.",
        canStart: false,
        hint: null,
      }),
    );
    const missing = host.open("detail", { environmentId: STUDIO, taskId: "other" });
    expect(missing.read().state).toMatchObject({
      task: null,
      missing: { title: "Task not found" },
    });
  });
});

describe("the capture", () => {
  const captureId = "capture-1";
  type Origin = (typeof tasksContract)["topics"]["capture"]["params"]["Type"]["origin"];
  const openCapture = (origin: Origin = null) => {
    const topic = host.open("capture", { captureId, origin });
    return {
      topic,
      state: () => topic.read().state,
      run: (command: Parameters<Host["run"]>[0], payload: Record<string, unknown>) =>
        run(command, { captureId, ...payload }),
    };
  };

  it("files what is typed and adds one task after another", async () => {
    await begin([]);
    const list = await openList();
    const capture = openCapture();
    expect(capture.state()).toMatchObject({
      placeholder: "New task",
      canAdd: false,
      machine: "Mac Studio",
      machines: [],
      project: null,
      due: "Due",
      priorityLabel: "Priority",
      isUnavailable: false,
    });
    await capture.run("captureText", { text: "Fix the login #site @tomorrow" });
    await eventually(() =>
      expect(capture.state()).toMatchObject({ canAdd: true, project: "site", due: "Tomorrow" }),
    );
    await capture.run("capturePriority", { priority: "high" });
    expect(
      await capture.run("captureAdd", {
        text: "Fix the login #site @tomorrow",
        openDetails: false,
      }),
    ).toEqual({ added: true, opens: null, restore: null });
    await eventually(() =>
      expect(capture.state()).toMatchObject({
        added: "1 task added",
        placeholder: "Another task",
        canAdd: false,
        // The next one starts with what was chosen by hand.
        priority: "high",
        due: "Due",
      }),
    );
    await eventually(() =>
      expect([...node.tasks.values()]).toMatchObject([
        { title: "Fix the login", projectId: "site", dueAt: dueIn(1), priority: "high" },
      ]),
    );
    // Typed before the last add arrived.
    await capture.run("captureText", { text: "T" });
    expect(await capture.run("captureAdd", { text: "- One\n- Two", openDetails: false })).toEqual({
      added: true,
      opens: null,
      restore: null,
    });
    await eventually(() => expect(capture.state().added).toBe("3 tasks added"));
    expect(capture.state().canAdd).toBe(true);
    await eventually(() => expect(list.outline()).toContain("  Two"));
    // The project of the last one is where the next capture starts.
    capture.topic.close();
    const next = openCapture();
    expect(next.state().added).toBeNull();
  });

  it("starts where the list is narrowed to, and names the one task to open", async () => {
    await begin([]);
    await openList();
    await run("selectProject", { projectId: `${STUDIO}:ryco` });
    const capture = openCapture();
    expect(capture.state().project).toBe("ryco");
    const { opens } = (await capture.run("captureAdd", {
      text: "Look into it",
      openDetails: true,
    })) as { readonly opens: { readonly taskId: string } };
    expect(node.read(opens.taskId)).toMatchObject({ title: "Look into it", projectId: "ryco" });
    // The capture is closing: a second tap adds nothing.
    expect(await capture.run("captureAdd", { text: "Again", openDetails: false })).toEqual({
      added: false,
      opens: null,
      restore: "Again",
    });
  });

  it("gives back what the machine did not take", async () => {
    await begin([]);
    const capture = openCapture();
    node.server.createLocalTask.mockImplementationOnce(async () => {
      throw new Error("Full.");
    });
    expect(
      await capture.run("captureAdd", { text: "One @tomorrow\nTwo", openDetails: false }),
    ).toEqual({
      added: true,
      opens: null,
      restore: "One @tomorrow",
    });
    await eventually(() => expect(capture.state().added).toBe("1 task added"));
    expect(await answer("ok")).toMatchObject({ title: "Couldn’t add the task" });

    host.goOffline(STUDIO);
    expect(await capture.run("captureAdd", { text: "Later", openDetails: false })).toEqual({
      added: false,
      opens: null,
      restore: "Later",
    });
    expect(await answer("ok")).toMatchObject({
      message: "Its machine is offline. Your text is still here.",
    });
  });

  it("adds a task from a chat to its machine and project, linked to it", async () => {
    await begin([]);
    pair(host, LAPTOP, "Laptop");
    host.sync([], { environmentId: LAPTOP, projects: [project("other", "other")] });
    const capture = openCapture({
      environmentId: STUDIO,
      projectId: "site",
      link: { kind: "thread", threadId: "t1", title: "Fix the login" },
    });
    expect(capture.state()).toMatchObject({
      machine: "Mac Studio",
      project: "site",
      link: "Chat: Fix the login",
    });
    await capture.run("captureAdd", { text: "Write the notes", openDetails: false });
    await eventually(() =>
      expect(
        [...node.tasks.values()].map(({ title, projectId, links }) => [title, projectId, links]),
      ).toEqual([["Write the notes", "site", [{ kind: "thread", threadId: "t1" }]]]),
    );
    // The next one is linked to it as well, until the person says otherwise.
    expect(capture.state().link).not.toBeNull();
    await capture.run("captureDropLink", {});
    expect(capture.state().link).toBeNull();
    capture.topic.close();

    // The link stays with the machine it points at.
    const next = openCapture({
      environmentId: STUDIO,
      projectId: "ryco",
      link: {
        kind: "pull-request",
        number: 7,
        title: "Faster build",
        url: "https://example.invalid/7",
      },
    });
    expect(next.state().link).toBe("Pull request #7: Faster build");
    await next.run("captureMachine", { id: LAPTOP });
    expect(next.state()).toMatchObject({ machine: "Laptop", link: null });
    await next.run("captureMachine", { id: STUDIO });
    expect(next.state().link).toBe("Pull request #7: Faster build");
  });

  it("does not add a task of a chat to another machine than the chat's", async () => {
    await begin([]);
    pair(host, LAPTOP, "Laptop");
    host.sync([], { environmentId: LAPTOP });
    host.goOffline(STUDIO);
    const capture = openCapture({
      environmentId: STUDIO,
      projectId: null,
      link: { kind: "thread", threadId: "t1", title: "Fix the login" },
    });
    expect(capture.state().isUnavailable).toBe(true);
    expect(await answer("ok")).toMatchObject({ title: "Mac Studio can’t take tasks right now" });
  });

  it("says when no machine takes a task", async () => {
    await begin([]);
    host.goOffline(STUDIO);
    const capture = openCapture();
    expect(capture.state().isUnavailable).toBe(true);
    expect(await answer("ok")).toMatchObject({ title: "No machine to add it to" });
  });
});
