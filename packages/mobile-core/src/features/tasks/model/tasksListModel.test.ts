import { dueAtForDay, type LocalTaskView } from "@ryco/client-runtime/state/tasks";
import {
  ChatAttachmentId,
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@ryco/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildTaskRow,
  buildTaskSections,
  countTasksDueToday,
  openableTaskChats,
  taskChips,
  taskMatchesQuery,
  type TaskRowContext,
} from "./tasksListModel.ts";
import type { SidebarThreadSummary } from "@ryco/client-runtime/state/threads";
import {
  buildTaskGroups,
  taskGroupItems,
  canEditTaskGroup,
  type TaskGroupSlice,
} from "./taskGroupsModel.ts";
import { taskSearchResults } from "./taskSearchModel.ts";

// Sunday, Oct 18 2026, 10:00 local time.
const NOW = new Date(2026, 9, 18, 10).getTime();
const day = (offset: number) => dueAtForDay(new Date(2026, 9, 18 + offset, 12).getTime());
const RYCO = ProjectId.make("p-ryco");

function task(taskId: string, overrides: Partial<LocalTaskView> = {}): LocalTaskView {
  return {
    taskId,
    revision: 1,
    title: `Task ${taskId}`,
    notes: "",
    priority: "normal",
    dueAt: null,
    projectId: null,
    links: [],
    files: [],
    state: "todo",
    createdAt: "2026-10-10T00:00:00.000Z",
    updatedAt: "2026-10-10T00:00:00.000Z",
    status: "todo",
    delegations: [],
    optimisticStarts: [],
    creating: false,
    saving: false,
    ...overrides,
  };
}

const MAC = EnvironmentId.make("env-mac");
const MINI = EnvironmentId.make("env-mini");

const context: TaskRowContext = {
  environmentId: MAC,
  machineLabel: null,
  offline: false,
  nowMs: NOW,
  projectNames: new Map([[RYCO, "ryco"]]),
  getSummary: () => undefined,
  canStart: true,
};

function delegation(threadId: string, status: LocalTaskView["delegations"][number]["status"]) {
  return {
    commandId: CommandId.make(`command-${threadId}`),
    threadId: ThreadId.make(threadId),
    messageId: MessageId.make(`message-${threadId}`),
    sequence: 1,
    branch: null,
    dispatched: true,
    status,
    error: null,
    createdAt: "2026-10-11T00:00:00.000Z",
  };
}

/** Tasks of one machine, as the merged list takes them. */
const on = (...tasks: LocalTaskView[]) =>
  tasks.map((subject) => ({ environmentId: MAC, task: subject }));
const contextOf = () => context;

describe("buildTaskSections", () => {
  it("files overdue and today under Today, then Upcoming, No date and Done, with counts", () => {
    const sections = buildTaskSections(
      on(
        task("late", { dueAt: day(-2) }),
        task("today", { dueAt: day(0) }),
        task("friday", { dueAt: day(5) }),
        task("someday"),
        task("done", { state: "done", status: "done" }),
      ),
      { environmentId: null, projectId: null, query: "" },
      contextOf,
    );
    expect(sections.map((section) => [section.key, section.count])).toEqual([
      ["today", 2],
      ["upcoming", 1],
      ["none", 1],
      ["done", 1],
    ]);
    expect(sections[0]!.rows.map((row) => row.taskId)).toEqual(["late", "today"]);
  });

  it("sorts a day's tasks by priority, then newest first", () => {
    const sections = buildTaskSections(
      on(
        task("normal-old", { dueAt: day(0), createdAt: "2026-10-01T00:00:00.000Z" }),
        task("normal-new", { dueAt: day(0), createdAt: "2026-10-12T00:00:00.000Z" }),
        task("urgent", { dueAt: day(0), priority: "urgent" }),
      ),
      { environmentId: null, projectId: null, query: "" },
      contextOf,
    );
    expect(sections[0]!.rows.map((row) => row.taskId)).toEqual([
      "urgent",
      "normal-new",
      "normal-old",
    ]);
  });

  it("offers Start on what is due now, and Chat wherever a task has one", () => {
    const sections = buildTaskSections(
      on(
        task("today", { dueAt: day(0) }),
        task("later", { dueAt: day(3) }),
        task("later-chat", { dueAt: day(3), delegations: [delegation("c", "running")] }),
      ),
      { environmentId: null, projectId: null, query: "" },
      contextOf,
    );
    const actions = Object.fromEntries(
      sections.flatMap((section) =>
        section.rows.map((row) => [row.taskId, row.chatAction?.kind ?? null]),
      ),
    );
    expect(actions).toEqual({ today: "start", later: null, "later-chat": "open" });
  });

  it("leaves out other projects' tasks and those the search does not match", () => {
    const sections = buildTaskSections(
      on(
        task("a", { projectId: RYCO, title: "Fix the login loop" }),
        task("b", { projectId: RYCO, title: "Write docs" }),
        task("c", { title: "Fix the login loop elsewhere" }),
      ),
      { environmentId: null, projectId: RYCO, query: "login" },
      contextOf,
    );
    expect(sections.flatMap((section) => section.rows.map((row) => row.taskId))).toEqual(["a"]);
  });
});

describe("buildTaskRow", () => {
  it("omits a private delegation from chat counts, activity and the open action", () => {
    const item = task("private", { delegations: [delegation("secret", "needs-you")] });
    const row = buildTaskRow(item, {
      ...context,
      privacy: { active: true, privateTagKeys: new Set(["private"]) },
      getSummary: () => ({
        tags: ["Private"],
        session: null,
        interactionMode: "default",
        hasPendingApprovals: true,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        latestTurn: null,
        branch: "confidential",
      }),
    });
    expect(row).toMatchObject({ chips: [], chatWord: null, chatAction: { kind: "start" } });
  });

  it("reads the project, the due day and the priority", () => {
    const row = buildTaskRow(
      task("t", { projectId: RYCO, dueAt: day(0), priority: "high" }),
      context,
    );
    expect(row).toMatchObject({
      projectName: "ryco",
      dueLabel: "Today",
      dueTone: "soon",
      meta: "ryco · due today",
      priorityMark: "high",
      chatAction: { kind: "start" },
    });
    expect(buildTaskRow(task("late", { dueAt: day(-1) }), context).dueTone).toBe("overdue");
    expect(buildTaskRow(task("later", { dueAt: day(9) }), context).dueTone).toBe("later");
  });

  it("opens the most urgent chat, and shows its word", () => {
    const row = buildTaskRow(
      task("t", {
        delegations: [delegation("old", "review"), delegation("waiting", "needs-you")],
      }),
      context,
    );
    expect(row.chatAction).toEqual({ kind: "open", threadId: ThreadId.make("waiting") });
    expect(row.chatWord).toBe("needs-you");
  });

  it("offers nothing on a done task, nor Start where no chat can start", () => {
    expect(buildTaskRow(task("d", { state: "done" }), context).chatAction).toBeNull();
    expect(buildTaskRow(task("t"), { ...context, canStart: false }).chatAction).toBeNull();
  });
});

describe("taskChips", () => {
  it("shows links in order, then how many chats and files", () => {
    const chips = taskChips(
      task("t", {
        links: [
          { kind: "pr", number: 1138 },
          { kind: "branch", name: "mobile/push" },
          { kind: "thread", threadId: ThreadId.make("linked") },
          { kind: "pr", number: 1138, url: "https://github.com/a/b/pull/1138" },
        ],
        files: [
          {
            fileId: ChatAttachmentId.make("f1"),
            type: "file",
            name: "spec.pdf",
            mimeType: "application/pdf",
            sizeBytes: 10,
            addedAt: "2026-10-10T00:00:00.000Z",
          },
        ],
      }),
      [
        {
          key: "thread:linked",
          threadId: ThreadId.make("linked"),
          status: "review",
          branch: null,
          linked: true,
          optimistic: false,
          error: null,
          startFailed: false,
        },
      ],
    );
    expect(chips.map((chip) => chip.label)).toEqual([
      "PR #1138",
      "mobile/push",
      "1 chat",
      "1 file",
    ]);
  });
});

describe("openableTaskChats", () => {
  it("skips chats that are gone and puts the latest of a kind first", () => {
    const base = {
      branch: null,
      linked: false,
      optimistic: false,
      error: null,
      startFailed: false,
    };
    const chats = openableTaskChats([
      { ...base, key: "a", threadId: ThreadId.make("a"), status: "review" },
      { ...base, key: "b", threadId: ThreadId.make("b"), status: "unavailable" },
      { ...base, key: "c", threadId: ThreadId.make("c"), status: "review" },
      { ...base, key: "d", threadId: ThreadId.make("d"), status: "running" },
    ]);
    expect(chats.map((chat) => chat.key)).toEqual(["d", "c", "a"]);
  });
});

describe("taskMatchesQuery", () => {
  it("surfaces and searches an assignee on a task row and across machines", () => {
    const assigned = task("review", { assignee: "Ada Lovelace", projectId: RYCO });
    expect(taskMatchesQuery(assigned, "review ada")).toBe(true);
    expect(buildTaskRow(assigned, context)).toMatchObject({
      assignee: "Ada Lovelace",
      meta: "ryco · Ada Lovelace",
    });
    const results = taskSearchResults(
      [{ environmentId: MAC, label: "Mac", projectNames: context.projectNames, tasks: [assigned] }],
      "lovelace",
      NOW,
    );
    expect(results[0]?.subtitle).toBe("ryco · Ada Lovelace");
  });
  it("matches every word across the title, notes and links", () => {
    const subject = task("t", {
      title: "Ship push",
      notes: "Needs the Hub deploy",
      links: [{ kind: "pr", number: 42, title: "Live Activity counts" }],
    });
    expect(taskMatchesQuery(subject, "push hub")).toBe(true);
    expect(taskMatchesQuery(subject, "#42 activity")).toBe(true);
    expect(taskMatchesQuery(subject, "push android")).toBe(false);
  });
});

describe("buildTaskSections across machines", () => {
  it("merges every machine's tasks, names the machine and keeps offline ones read-only", () => {
    const sections = buildTaskSections(
      [
        { environmentId: MAC, task: task("a", { dueAt: day(0) }) },
        { environmentId: MINI, task: task("a", { dueAt: day(0), title: "Same id elsewhere" }) },
      ],
      { environmentId: null, projectId: null, query: "" },
      (environmentId) =>
        environmentId === MAC
          ? { ...context, machineLabel: "MacBook" }
          : { ...context, environmentId: MINI, machineLabel: "Mac mini", offline: true },
    );
    const rows = sections[0]!.rows;
    expect(rows.map((row) => row.key)).toEqual(["env-mac:a", "env-mini:a"]);
    expect(rows[0]).toMatchObject({ meta: "MacBook · due today", chatAction: { kind: "start" } });
    expect(rows[1]).toMatchObject({
      offline: true,
      meta: "Mac mini · offline · due today",
      chatAction: null,
    });
  });

  it("filters to one machine", () => {
    const sections = buildTaskSections(
      [
        { environmentId: MAC, task: task("a") },
        { environmentId: MINI, task: task("b") },
      ],
      { environmentId: MINI, projectId: null, query: "" },
      (environmentId) => ({ ...context, environmentId }),
    );
    expect(sections.flatMap((section) => section.rows.map((row) => row.key))).toEqual([
      "env-mini:b",
    ]);
  });
});

describe("countTasksDueToday", () => {
  it("counts open tasks due today or overdue", () => {
    expect(
      countTasksDueToday(
        [
          task("a", { dueAt: day(0) }),
          task("b", { dueAt: day(-3) }),
          task("c", { dueAt: day(2) }),
          task("d", { dueAt: day(0), state: "done" }),
        ],
        NOW,
      ),
    ).toBe(2);
  });
});

describe("taskSearchResults", () => {
  const MAC = EnvironmentId.make("env-mac");
  const MINI = EnvironmentId.make("env-mini");
  it("finds tasks on every machine, open title matches first, with their route", () => {
    const results = taskSearchResults(
      [
        {
          environmentId: MAC,
          label: "MacBook",
          projectNames: new Map([[RYCO, "ryco"]]),
          tasks: [
            task("notes-match", { notes: "check the redirect" }),
            task("done-match", { title: "Redirect done", state: "done" }),
            task("title-match", {
              title: "Check redirect on Safari",
              projectId: RYCO,
              dueAt: day(2),
            }),
            task("no-match", { title: "Other" }),
          ],
        },
        { environmentId: MINI, label: "Mac mini", projectNames: new Map(), tasks: [] },
      ],
      "redirect",
      NOW,
    );
    expect(results.map((result) => result.taskId)).toEqual([
      "title-match",
      "notes-match",
      "done-match",
    ]);
    expect(results[0]).toMatchObject({
      subtitle: "MacBook · ryco · due Tue",
      trailing: "Tue",
      route: { name: "TaskDetail", params: { environmentId: MAC, taskId: "title-match" } },
    });
    expect(results[2]!.subtitle).toBe("MacBook · done");
    expect(taskSearchResults([], "  ", NOW)).toEqual([]);
  });
});

describe("thread groups on the Tasks tab", () => {
  const ID = ThreadId.make("same");
  const all = { environmentId: null, projectId: null, query: "" };
  const summary = (
    machine: EnvironmentId,
    id: ThreadId,
    patch: Partial<SidebarThreadSummary> = {},
  ): SidebarThreadSummary => ({
    environmentId: machine,
    id,
    projectId: RYCO,
    title: `Thread of ${machine}`,
    interactionMode: "default",
    session: null,
    createdAt: "2026-10-10T00:00:00Z",
    archivedAt: null,
    latestTurn: null,
    branch: null,
    worktreePath: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...patch,
  });
  const slice = (
    environmentId: EnvironmentId,
    tasks: LocalTaskView[],
    patch: Partial<TaskGroupSlice> = {},
  ): TaskGroupSlice => ({
    machine: {
      environmentId,
      label: String(environmentId),
      connected: true,
      reachable: true,
      groupAccess: "write",
    },
    environment: { saved: null, readAt: NOW, status: "ready", truncated: false },
    tasks,
    projects: [{ id: RYCO, name: "Ryco" }],
    getSummary: (id) => summary(environmentId, id),
    ...patch,
  });
  const group = task("group", {
    threadGroup: "listed",
    title: "A release",
    projectId: RYCO,
    links: [
      { kind: "thread", threadId: ID, environmentId: MINI },
      { kind: "pr", number: 3 },
      { kind: "thread", threadId: ID },
    ],
  });
  it("orders pinned groups first, keeps done groups and separates colliding task ids", () => {
    const groups = buildTaskGroups(
      [
        slice(MAC, [group, task("none"), task("former", { threadGroup: "off" })]),
        slice(MINI, [task("group", { threadGroup: "pinned", title: "Z test", state: "done" })]),
      ],
      all,
    );
    expect(groups.map((row) => row.owner)).toEqual([MINI, MAC]);
    expect(new Set(groups.map((row) => row.key)).size).toBe(2);
    expect(taskGroupItems(groups, groups[1]!.key).map((item) => item.kind)).toEqual([
      "group",
      "group",
      "member",
      "member",
    ]);
  });
  it("uses the owner filter for the group, preserves order and opens members on their own machines", () => {
    const groups = buildTaskGroups(
      [
        slice(MAC, [group]),
        slice(MINI, [group], {
          getSummary: (id) => summary(MINI, id, { hasPendingUserInput: true }),
        }),
      ],
      { ...all, environmentId: MAC, projectId: RYCO },
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map(({ chat }) => chat?.ref)).toEqual([
      { environmentId: MINI, threadId: ID },
      { environmentId: MAC, threadId: ID },
    ]);
    expect(groups[0]).toMatchObject({ attention: 1, missing: 0, writable: true, savedAt: null });
  });
  it("retains delegated members once, ahead of the ordered links", () => {
    const [row] = buildTaskGroups(
      [slice(MAC, [{ ...group, delegations: [delegation("same", "running")] }]), slice(MINI, [])],
      all,
    );
    expect(row?.members.map((entry) => [entry.index, entry.chat?.machine])).toEqual([
      [null, MAC],
      [0, MINI],
    ]);
  });
  it.each([
    { hiddenAt: "2026-10-12" },
    { archivedAt: "2026-10-12" },
    { environmentId: MAC },
    { id: ThreadId.make("other") },
  ])("labels an inaccessible member without revealing its title %o", (patch) => {
    const slices = [
      slice(MAC, [group]),
      slice(MINI, [], { getSummary: (id) => summary(MINI, id, { title: "secret", ...patch }) }),
    ];
    expect(buildTaskGroups(slices, all)[0]).toMatchObject({
      missing: 1,
      members: [{ chat: null }, { chat: { machine: MAC } }],
    });
    expect(buildTaskGroups(slices, { ...all, query: "secret" })).toEqual([]);
    expect(buildTaskGroups(slices, { ...all, query: "thread of env-mac" })).toHaveLength(1);
  });
  it("keeps private member titles and status out of groups and search while sharing", () => {
    const slices = [
      slice(MAC, [group]),
      slice(MINI, [], {
        getSummary: (id) =>
          summary(MINI, id, { title: "secret", tags: ["Private"], hasPendingUserInput: true }),
      }),
    ];
    const privacy = { active: true, privateTagKeys: new Set(["private"]) };
    expect(buildTaskGroups(slices, all, privacy)[0]).toMatchObject({
      missing: 1,
      attention: 0,
      members: [{ chat: null }, { chat: { machine: MAC } }],
    });
    expect(buildTaskGroups(slices, { ...all, query: "secret" }, privacy)).toEqual([]);
    expect(buildTaskGroups(slices, { ...all, query: "secret" })).toHaveLength(1);
  });
  it("never reads an offline machine's cached titles, retaining the group owner's saved time", () => {
    const neverRead = vi.fn(() => summary(MAC, ID));
    const groups = buildTaskGroups(
      [
        slice(MAC, [group], {
          machine: { environmentId: MAC, label: "Mac", connected: false, reachable: true },
          getSummary: neverRead,
          environment: {
            status: "ready",
            readAt: NOW,
            truncated: false,
            saved: { ids: new Set([group.taskId]), readAt: NOW - 10_000 },
          },
        }),
        slice(MINI, []),
      ],
      all,
    );
    expect(neverRead).not.toHaveBeenCalled();
    expect(groups[0]).toMatchObject({
      owner: MAC,
      missing: 1,
      savedAt: NOW - 10_000,
      writable: false,
    });
    expect(groups[0]?.members[0]?.chat?.ref.environmentId).toBe(MINI);
  });
  it("allows edits only with a complete live list, keeping individual saved times", () => {
    const restored = { ids: new Set([group.taskId]), readAt: NOW - 20_000 };
    const owner = slice(MAC, [group, task("new", { threadGroup: "listed" })], {
      environment: { status: "ready", readAt: NOW, saved: restored, truncated: true },
    });
    const [old, newer] = buildTaskGroups([owner], all);
    expect(old).toMatchObject({ savedAt: restored.readAt, writable: false });
    expect(newer).toMatchObject({ savedAt: null, writable: false });
    const shown = buildTaskRow(group, {
      ...context,
      saved: { ids: restored.ids, label: "Saved earlier" },
    });
    expect(shown).toMatchObject({
      offline: false,
      readOnly: true,
      savedLabel: "Saved earlier",
      meta: "ryco · Saved earlier",
    });
    const active = slice(MAC, [group]);
    expect(canEditTaskGroup(active.machine, active.environment, group)).toBe(true);
    for (const patch of [{ truncated: true }, { saved: restored }, { readAt: null }]) {
      expect(canEditTaskGroup(active.machine, { ...active.environment, ...patch }, group)).toBe(
        false,
      );
    }
    expect(
      canEditTaskGroup({ ...active.machine, groupAccess: "read" }, active.environment, group),
    ).toBe(false);
    expect(
      canEditTaskGroup(active.machine, { ...active.environment, status: "error" }, group),
    ).toBe(false);
    expect(canEditTaskGroup(active.machine, active.environment, { ...group, saving: true })).toBe(
      false,
    );
  });
});
