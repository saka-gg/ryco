import {
  createLocalTaskWriter,
  useLocalTasksStore,
  type GroupChat,
} from "@ryco/client-runtime/state/tasks";
import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  ChatAttachmentId,
  CommandId,
  EnvironmentId,
  LocalTaskError,
  MessageId,
  ThreadId,
  type LocalTask,
  type LocalTaskUpdateInput,
} from "@ryco/contracts";
import { LOCAL_TASK_ASSIGNEE_MAX_LENGTH, LOCAL_TASK_MAX_LINKS } from "@ryco/contracts/local-tasks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const runtime = vi.hoisted(() => ({
  ready: true,
  supports: true,
  assignees: true,
  session: {},
  memberSession: {},
  alert: vi.fn(),
  denied: new Set<string>(),
  sharing: false,
  update: vi.fn(),
  writer: vi.fn(),
  summaries: new Map<string, Record<string, object>>(),
}));
vi.mock("../../connection/environmentMutationReady.ts", () => ({
  readEnvironmentMutationReady: () => runtime.ready,
}));
vi.mock("@ryco/client-runtime/state/threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ryco/client-runtime/state/threads")>()),
  useStore: { getState: () => runtime.summaries },
  selectEnvironmentState: (_state: unknown, id: string) => ({
    sidebarThreadSummaryById: runtime.summaries.get(id) ?? {},
  }),
  fullThreadEntry: (entry: object | undefined) => entry,
}));

import { createTaskActions } from "./actions.ts";
import { englishTaskTexts } from "./texts.ts";

const confirm = vi.fn(async () => false);
const {
  confirmDeleteTask,
  confirmRemoveTaskFile,
  currentGroupMember,
  editTaskGroup,
  setTaskAssignee,
  setTaskGroupVisibility,
} = createTaskActions({
  runtime: { mobileLocalTaskWriter: runtime.writer },
  newId: () => "task",
  texts: englishTaskTexts,
  readSession: (id) => (id === "studio" ? runtime.memberSession : runtime.session),
  readMethodCapability: (id) => ({ allowed: !runtime.denied.has(id) }),
  readServerConfig: () => ({
    environment: {
      capabilities: {
        localTaskThreadGroups: runtime.supports,
        localTaskAssignees: runtime.assignees,
      },
    },
  }),
  readSharingPrivacy: () => ({ active: runtime.sharing, privateTagKeys: new Set(["private"]) }),
  reportFailure: runtime.alert,
  confirm,
});

const laptop = EnvironmentId.make("laptop");
const studio = EnvironmentId.make("studio");
const threadId = ThreadId.make("chat");
const group: LocalTask = {
  taskId: "release",
  title: "Release",
  revision: 2,
  state: "todo",
  priority: "normal",
  status: "todo",
  threadGroup: "listed",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  notes: "",
  projectId: null,
  dueAt: null,
  files: [],
  delegations: [],
  links: [{ kind: "thread", threadId, environmentId: studio }],
};
const chat: GroupChat = {
  ref: { environmentId: studio, threadId },
  title: "Studio chat",
  machine: "Studio",
  project: "Ryco",
  status: "review",
  recent: group.createdAt,
};
const summary = {
  environmentId: studio,
  id: threadId,
  title: "Studio chat",
  archivedAt: null,
  latestTurn: null,
  session: null,
};

describe("phone group interactions", () => {
  beforeEach(() => {
    runtime.ready = true;
    runtime.sharing = false;
    runtime.supports = true;
    runtime.assignees = true;
    runtime.denied.clear();
    runtime.alert.mockClear();
    runtime.writer.mockReset().mockReturnValue({ updateAtRevision: runtime.update });
    runtime.update.mockReset().mockResolvedValue("saved");
    runtime.summaries.set(laptop, { [threadId]: { ...summary, environmentId: laptop } });
    runtime.summaries.set(studio, { [threadId]: summary });
    useLocalTasksStore.getState().applyList(laptop, [group], { readAt: 100, since: 0 });
  });
  afterEach(() => {
    useLocalTasksStore.getState().clear(laptop);
    useLocalTasksStore.getState().clear(studio);
    runtime.summaries.clear();
  });
  it("writes only the group order on its owner, leaving member chats alone", () => {
    setTaskGroupVisibility(laptop, group, "pinned");
    expect(runtime.writer).toHaveBeenCalledExactlyOnceWith(laptop);
    expect(runtime.update).toHaveBeenCalledExactlyOnceWith(
      { taskId: group.taskId, expectedRevision: group.revision, threadGroup: "pinned" },
      expect.any(Function),
    );
  });
  it("adds a scoped reference without copying titles or changing the target machine", () => {
    const empty = { ...group, revision: 3, links: [] };
    useLocalTasksStore.getState().applyList(laptop, [empty], { readAt: 101, since: 0 });
    editTaskGroup(laptop, empty, { kind: "add", ref: chat.ref });
    expect(runtime.writer).toHaveBeenCalledExactlyOnceWith(laptop);
    expect(runtime.update).toHaveBeenCalledExactlyOnceWith(
      { taskId: group.taskId, expectedRevision: empty.revision, links: group.links },
      expect.any(Function),
    );
    useLocalTasksStore
      .getState()
      .applyList(laptop, [{ ...group, revision: 4 }], { readAt: 102, since: 0 });
    const current = { ...group, revision: 4 };
    editTaskGroup(laptop, current, { kind: "add", ref: chat.ref });
    expect(runtime.update).toHaveBeenCalledTimes(1);
    editTaskGroup(laptop, current, { kind: "add", ref: { environmentId: laptop, threadId } });
    expect(runtime.update).toHaveBeenLastCalledWith(
      {
        taskId: group.taskId,
        expectedRevision: current.revision,
        links: [...group.links, { kind: "thread", threadId }],
      },
      expect.any(Function),
    );
  });
  it("keeps other link positions and delegation history intact during move and unlink", () => {
    const delegated = ThreadId.make("started");
    const current: LocalTask = {
      ...group,
      revision: 3,
      delegations: [
        {
          commandId: CommandId.make("command"),
          threadId: delegated,
          messageId: MessageId.make("message"),
          sequence: 1,
          branch: null,
          dispatched: true,
          status: "running",
          error: null,
          createdAt: group.createdAt,
        },
      ],
      links: [...group.links, { kind: "pr", number: 2 }, { kind: "thread", threadId }],
    };
    useLocalTasksStore.getState().applyList(laptop, [current], { readAt: 101, since: 0 });
    const key = scopedThreadKey(chat.ref);
    const history = scopedThreadKey({ environmentId: laptop, threadId: delegated });
    editTaskGroup(laptop, current, { kind: "up", key });
    editTaskGroup(laptop, current, { kind: "remove", key: history });
    editTaskGroup(laptop, current, { kind: "down", key: history });
    editTaskGroup(laptop, current, {
      kind: "add",
      ref: { environmentId: laptop, threadId: delegated },
    });
    editTaskGroup(laptop, current, { kind: "remove", key: "missing" });
    expect(runtime.update).not.toHaveBeenCalled();
    editTaskGroup(laptop, current, { kind: "down", key });
    expect(runtime.update).toHaveBeenCalledExactlyOnceWith(
      {
        taskId: group.taskId,
        expectedRevision: current.revision,
        links: [{ kind: "thread", threadId }, { kind: "pr", number: 2 }, ...group.links],
      },
      expect.any(Function),
    );
    editTaskGroup(laptop, current, { kind: "remove", key });
    expect(runtime.update).toHaveBeenLastCalledWith(
      { taskId: group.taskId, expectedRevision: current.revision, links: current.links.slice(1) },
      expect.any(Function),
    );
  });
  it("rejects stale targets, private threads, full tasks and unlisted groups", () => {
    const empty: LocalTask = { ...group, revision: 3, links: [] };
    useLocalTasksStore.getState().applyList(laptop, [empty], { readAt: 101, since: 0 });
    const add = { kind: "add", ref: chat.ref } as const;
    editTaskGroup(laptop, group, add);
    runtime.denied.add(studio);
    editTaskGroup(laptop, empty, add);
    runtime.denied.clear();
    runtime.denied.add(laptop);
    editTaskGroup(laptop, empty, add);
    runtime.denied.clear();
    runtime.sharing = true;
    runtime.summaries.set(studio, { [threadId]: { ...summary, tags: ["Private"] } });
    editTaskGroup(laptop, empty, add);
    runtime.summaries.set(studio, { [threadId]: summary });
    const full: LocalTask = {
      ...empty,
      revision: 4,
      links: Array.from({ length: LOCAL_TASK_MAX_LINKS }, (_, i) => ({
        kind: "pr",
        number: i + 1,
      })),
    };
    useLocalTasksStore.getState().applyList(laptop, [full], { readAt: 102, since: 0 });
    editTaskGroup(laptop, full, add);
    const off: LocalTask = { ...empty, revision: 5, threadGroup: "off" };
    useLocalTasksStore.getState().applyList(laptop, [off], { readAt: 103, since: 0 });
    editTaskGroup(laptop, off, add);
    expect(runtime.writer).not.toHaveBeenCalled();
  });
  it("sets and clears only a local label, independently of group support", async () => {
    runtime.supports = false;
    expect(await setTaskAssignee(laptop, group, "  Ada Lovelace ", runtime.session)).toBe("saved");
    expect(runtime.update).toHaveBeenCalledExactlyOnceWith(
      { taskId: group.taskId, expectedRevision: group.revision, assignee: "Ada Lovelace" },
      expect.any(Function),
    );
    const updated = { ...group, revision: 3, assignee: "Ada Lovelace" };
    useLocalTasksStore.getState().applyList(laptop, [updated], { readAt: 101, since: 0 });
    expect(await setTaskAssignee(laptop, group, "stale", runtime.session)).toBe("unavailable");
    expect(await setTaskAssignee(laptop, updated, " Ada Lovelace ", runtime.session)).toBe("saved");
    expect(runtime.update).toHaveBeenCalledTimes(1);
    expect(await setTaskAssignee(laptop, updated, " ", runtime.session)).toBe("saved");
    expect(runtime.update).toHaveBeenLastCalledWith(
      { taskId: group.taskId, expectedRevision: updated.revision, assignee: null },
      expect.any(Function),
    );
  });
  it("refuses invalid labels and edits on an unsupported, unauthorized or disconnected owner", async () => {
    const assign = (name: string) => setTaskAssignee(laptop, group, name, runtime.session);
    expect(await assign("x".repeat(LOCAL_TASK_ASSIGNEE_MAX_LENGTH + 1))).toBe("unavailable");
    expect(await assign("Ada\nLovelace")).toBe("unavailable");
    runtime.assignees = false;
    expect(await assign("Ada")).toBe("unavailable");
    runtime.assignees = true;
    runtime.denied.add(laptop);
    expect(await assign("Ada")).toBe("unavailable");
    runtime.denied.clear();
    runtime.ready = false;
    expect(await assign("Ada")).toBe("unavailable");
    expect(runtime.writer).not.toHaveBeenCalled();
  });
  it("ignores stale taps after a disconnect, capability loss or concurrent revision", () => {
    setTaskGroupVisibility(laptop, group, "listed");
    runtime.ready = false;
    setTaskGroupVisibility(laptop, group, "pinned");
    runtime.ready = true;
    runtime.supports = false;
    setTaskGroupVisibility(laptop, group, "pinned");
    runtime.supports = true;
    useLocalTasksStore
      .getState()
      .applyList(laptop, [{ ...group, revision: 3 }], { readAt: 101, since: 0 });
    setTaskGroupVisibility(laptop, group, "off");
    expect(runtime.writer).not.toHaveBeenCalled();
  });
  it("keeps all edits read-only when the latest task list stopped early", async () => {
    useLocalTasksStore
      .getState()
      .applyList(laptop, [group], { readAt: 102, since: 0, coveredThrough: group.taskId });
    expect(await setTaskAssignee(laptop, group, "Ada", runtime.session)).toBe("unavailable");
    setTaskGroupVisibility(laptop, group, "off");
    editTaskGroup(laptop, group, { kind: "remove", key: scopedThreadKey(chat.ref) });
    expect(runtime.writer).not.toHaveBeenCalled();
  });
  it("leaves a concurrent assignment or change to group links intact on a node conflict", async () => {
    const updateLocalTask = vi
      .fn()
      .mockRejectedValue(new LocalTaskError({ reason: "conflict", message: "Task changed." }));
    const getLocalTask = vi
      .fn()
      .mockResolvedValue({ ...group, revision: 3, assignee: "Bob", threadGroup: "off" });
    runtime.writer.mockReturnValue(
      createLocalTaskWriter({
        environmentId: laptop,
        api: { updateLocalTask, getLocalTask },
        onError: vi.fn(),
      }),
    );
    expect(await setTaskAssignee(laptop, group, "Ada", runtime.session)).toBe("changed");
    expect(updateLocalTask).toHaveBeenCalledExactlyOnceWith({
      taskId: group.taskId,
      expectedRevision: 2,
      assignee: "Ada",
    });
    editTaskGroup(laptop, group, { kind: "remove", key: scopedThreadKey(chat.ref) });
    await vi.waitFor(() => expect(runtime.alert).toHaveBeenCalledOnce());
    expect(updateLocalTask).toHaveBeenCalledTimes(2);
    expect(updateLocalTask).toHaveBeenLastCalledWith({
      taskId: group.taskId,
      expectedRevision: 2,
      links: [],
    });
    expect(getLocalTask).not.toHaveBeenCalled();
  });
  it("uses the confirmed revision for a regular edit queued behind a label change", async () => {
    const first = Promise.withResolvers<LocalTask>();
    const assigned = { ...group, assignee: "Ada", revision: 3 };
    const updateLocalTask = vi.fn(async (input: LocalTaskUpdateInput) =>
      input.assignee !== undefined
        ? first.promise
        : { ...assigned, priority: "urgent" as const, revision: 4 },
    );
    const writer = createLocalTaskWriter({
      environmentId: laptop,
      api: { updateLocalTask },
      onError: vi.fn(),
    });
    runtime.writer.mockReturnValue(writer);
    const result = setTaskAssignee(laptop, group, "Ada", runtime.session);
    writer.update(group.taskId, { priority: "urgent" });
    expect(updateLocalTask).toHaveBeenCalledOnce();
    first.resolve(assigned);
    expect(await result).toBe("saved");
    expect(updateLocalTask).toHaveBeenLastCalledWith({
      taskId: group.taskId,
      expectedRevision: 3,
      priority: "urgent",
    });
  });
  it("requires the original session at edit time and again when the writer acquires an API", async () => {
    const updateLocalTask = vi.fn();
    const old = runtime.session;
    runtime.session = {};
    expect(await setTaskAssignee(laptop, group, "Ada", old)).toBe("changed");
    expect(runtime.writer).not.toHaveBeenCalled();
    runtime.writer.mockReturnValue(
      createLocalTaskWriter({
        environmentId: laptop,
        api: async () => ({ updateLocalTask }),
        onError: vi.fn(),
      }),
    );
    const result = setTaskAssignee(laptop, group, "Ada", runtime.session);
    runtime.session = {};
    expect(await result).toBe("unavailable");
    const next = setTaskAssignee(laptop, group, "Ada", runtime.session);
    runtime.assignees = false;
    expect(await next).toBe("unavailable");
    const empty = { ...group, revision: 3, links: [] };
    useLocalTasksStore.getState().applyList(laptop, [empty], { readAt: 102, since: 0 });
    editTaskGroup(laptop, empty, { kind: "add", ref: chat.ref });
    runtime.memberSession = {};
    await vi.waitFor(() => expect(runtime.alert).toHaveBeenCalledOnce());
    expect(updateLocalTask).not.toHaveBeenCalled();
  });
  it("does not promote a machine for a saved copy even if it just connected", () => {
    useLocalTasksStore
      .getState()
      .applyList(studio, [group], { readAt: 100, saved: true, since: 0 });
    setTaskGroupVisibility(studio, group, "pinned");
    expect(runtime.writer).not.toHaveBeenCalled();
  });
  it("opens only a member that is still visible at press time", () => {
    expect(currentGroupMember(chat.ref)).toBe(true);
    runtime.ready = false;
    expect(currentGroupMember(chat.ref)).toBe(false);
    runtime.ready = true;
    runtime.summaries.set(studio, { [threadId]: { ...summary, hiddenAt: group.updatedAt } });
    expect(currentGroupMember(chat.ref)).toBe(false);
    runtime.sharing = true;
    runtime.summaries.set(studio, { [threadId]: { ...summary, tags: ["Private"] } });
    expect(currentGroupMember(chat.ref)).toBe(false);
    runtime.summaries.delete(studio);
    expect(currentGroupMember(chat.ref)).toBe(false);
    expect(runtime.writer).not.toHaveBeenCalled();
  });
  it("deletes a task or a file only once confirmed", async () => {
    const remove = vi.fn(async () => undefined);
    const removeFile = vi.fn(async () => undefined);
    runtime.writer.mockReturnValue({ remove, removeFile });
    const file = { fileId: ChatAttachmentId.make("file"), name: "plan.pdf" };
    expect(await confirmDeleteTask(laptop, group)).toBe(false);
    await confirmRemoveTaskFile(laptop, group.taskId, file);
    expect(remove).not.toHaveBeenCalled();
    expect(removeFile).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    expect(await confirmDeleteTask(laptop, group)).toBe(true);
    await confirmRemoveTaskFile(laptop, group.taskId, file);
    expect(remove).toHaveBeenCalledExactlyOnceWith(group.taskId);
    expect(removeFile).toHaveBeenCalledExactlyOnceWith(group.taskId, "file");
  });
});
