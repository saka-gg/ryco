import { EMPTY_LOCAL_TASKS_STATE, type LocalTaskView } from "@ryco/client-runtime/state/tasks";
import { SHARING_PRIVACY_OFF } from "@ryco/client-runtime/state/threads";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { ChatAttachmentId, type LocalTaskFile, type ProjectId } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { CHECK_SETTLE_MS, createSettlingChecks } from "./settlingChecks.ts";
import { dueAtOfChoice, taskCaptureChoices, taskCaptureInputs } from "./taskCaptureModel.ts";
import { linkFromPrompt, taskChatHint, taskReadOnlyReason } from "./taskDetailText.ts";
import type { TaskMachine } from "./tasksMachinesModel.ts";
import { taskListItems, tasksListStatus, type TaskListSlice } from "./tasksListView.ts";

const NOW = new Date(2026, 9, 21, 12).getTime();
const FILE: LocalTaskFile = {
  fileId: ChatAttachmentId.make("file"),
  type: "file",
  name: "spec.pdf",
  mimeType: "application/pdf",
  sizeBytes: 10,
  addedAt: "2026-10-10T00:00:00.000Z",
};
const task = (taskId: string, more: Partial<LocalTaskView> = {}): LocalTaskView =>
  ({
    taskId,
    title: taskId,
    notes: "",
    priority: "normal",
    dueAt: null,
    projectId: null,
    links: [],
    files: [],
    state: "todo",
    status: "todo",
    delegations: [],
    optimisticStarts: [],
    revision: 1,
    createdAt: "2026-10-10T00:00:00.000Z",
    updatedAt: "2026-10-10T00:00:00.000Z",
    ...more,
  }) as LocalTaskView;

function slice(
  label: string,
  tasks: ReadonlyArray<LocalTaskView>,
  machine: Partial<TaskMachine> = {},
  environment: Partial<TaskListSlice["environment"]> = { readAt: 1, status: "ready" },
): TaskListSlice {
  return {
    machine: {
      environmentId: EnvironmentId.make(label.toLowerCase()),
      label,
      connected: true,
      reachable: true,
      ...machine,
    },
    environment: { ...EMPTY_LOCAL_TASKS_STATE, ...environment },
    tasks,
    projects: [],
    getSummary: () => undefined,
  };
}

const status = (
  slices: ReadonlyArray<TaskListSlice>,
  more: Partial<Parameters<typeof tasksListStatus>[0]> = {},
) =>
  tasksListStatus({
    machines: slices.map(({ machine }) => machine),
    slices,
    groupsOnly: false,
    searching: false,
    query: "",
    projectFiltered: false,
    tabStateLoaded: true,
    ...more,
  });

describe("taskListItems", () => {
  const items = (showAllDone: boolean) =>
    taskListItems({
      slices: [
        slice("Laptop", [
          task("open"),
          ...["a", "b", "c", "d", "e"].map((id) => task(id, { state: "done" })),
        ]),
      ],
      filter: { environmentId: null, projectId: null, query: "" },
      showMachine: false,
      nowMs: NOW,
      showAllDone,
      privacy: SHARING_PRIVACY_OFF,
    }).items;

  it("lists the latest completed tasks and offers the rest", () => {
    expect(items(false).map((item) => item.key)).toEqual([
      "heading:none",
      "row:laptop:open",
      "heading:done",
      expect.stringMatching(/^row:/),
      expect.stringMatching(/^row:/),
      expect.stringMatching(/^row:/),
      "more:done",
    ]);
    expect(items(false).at(-1)).toMatchObject({ label: "Show 2 more", expanded: false });
  });

  it("lists every completed task once asked to", () => {
    expect(items(true).filter((item) => item.kind === "row")).toHaveLength(6);
    expect(items(true).at(-1)).toMatchObject({ label: "Show fewer", expanded: true });
  });
});

describe("tasksListStatus", () => {
  it("names the machines that are away and whether their tasks still show", () => {
    const away = { connected: false, reachable: false };
    expect(status([slice("Laptop", [], away)]).offlineNotice).toBe(
      "Laptop is offline. Their tasks show as last read and can't change until they're back.",
    );
    expect(
      status([
        slice("Laptop", [], away, { readAt: null }),
        slice("Studio", [], away, { readAt: null }),
      ]).offlineNotice,
    ).toBe("Laptop, Studio are offline. Their tasks show once they're back.");
  });

  it("loads until the first machine answered, and says when none can", () => {
    const unread = { readAt: null };
    expect(status([slice("Laptop", [], {}, unread)]).loading).toBe(true);
    const offline = status([slice("Laptop", [], { connected: false, reachable: false }, unread)]);
    expect(offline).toMatchObject({ loading: false, canAdd: false });
    expect(offline.empty.title).toBe("Machine offline");
    expect(status([]).empty.title).toBe("No machine with tasks");
    expect(status([], { tabStateLoaded: false }).empty.title).toBe("Loading…");
  });

  it("offers to add a task to an empty list, not to an empty search", () => {
    const empty = [slice("Laptop", [])];
    expect(status(empty).empty).toMatchObject({ title: "No tasks yet", actionLabel: "Add a task" });
    expect(status(empty, { projectFiltered: true }).empty.title).toBe("No tasks in this project");
    expect(status(empty, { searching: true, query: "x" }).empty).toMatchObject({
      title: "No results",
      actionLabel: null,
    });
  });

  it("shows a failed read as the list while nothing was read, else as a line over it", () => {
    const error = { kind: "read", message: "Refused." } as const;
    const first = status([slice("Laptop", [], {}, { readAt: null, status: "error", error })]);
    expect(first).toMatchObject({ readError: null, loading: false });
    expect(first.empty).toMatchObject({ variant: "card", detail: "Refused." });
    expect(status([slice("Laptop", [], {}, { readAt: 1, status: "error", error })]).readError).toBe(
      "Refused.",
    );
  });
});

describe("createSettlingChecks", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const row = { key: "row", done: false, readOnly: false };

  it("shows a check at once and writes it when the row moves", () => {
    const write = vi.fn();
    const checks = createSettlingChecks<typeof row>({ write });
    checks.toggle(row);
    expect(checks.read().get("row")).toBe(true);
    expect(write).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CHECK_SETTLE_MS);
    expect(checks.read().has("row")).toBe(false);
    expect(write).toHaveBeenCalledExactlyOnceWith(row, true);
  });

  it("writes nothing for a check taken back, or on a read-only row", () => {
    const write = vi.fn();
    const checks = createSettlingChecks<typeof row>({ write });
    checks.toggle(row);
    checks.toggle(row);
    checks.toggle({ ...row, key: "saved", readOnly: true });
    vi.advanceTimersByTime(CHECK_SETTLE_MS);
    expect(write).not.toHaveBeenCalled();
  });

  it("writes what is still settling when the screen goes", () => {
    const write = vi.fn();
    const checks = createSettlingChecks<typeof row>({ write });
    checks.toggle(row);
    checks.flush();
    vi.advanceTimersByTime(CHECK_SETTLE_MS);
    expect(write).toHaveBeenCalledOnce();
  });
});

describe("task capture", () => {
  const draft = {
    text: "",
    projects: [{ projectId: "ryco" as ProjectId, name: "ryco" }],
    projectId: null,
    dueAt: null,
    priority: "normal" as const,
  };

  it("lets what is typed win over the chips", () => {
    const choices = taskCaptureChoices(
      { ...draft, text: "Fix it #ryco @tomorrow", dueAt: dueAtOfChoice("Today", NOW) },
      NOW,
    );
    expect(choices).toMatchObject({ canAdd: true, projectName: "ryco", dueLabel: "Tomorrow" });
    expect(choices.dueChoices.filter((choice) => choice.selected).map(({ id }) => id)).toEqual([
      "Tomorrow",
    ]);
  });

  it("adds one task per pasted line, but one when it opens the task", () => {
    const text = "First\nSecond\n\nThird";
    const add = (single: boolean) =>
      taskCaptureInputs({ ...draft, text }, { single, links: [] }, NOW).length;
    expect(add(false)).toBe(3);
    expect(add(true)).toBe(1);
    expect(taskCaptureInputs({ ...draft, text: "  " }, { single: false, links: [] }, NOW)).toEqual(
      [],
    );
  });
});

describe("task sheet text", () => {
  it("says why a task cannot change", () => {
    expect(
      taskReadOnlyReason({ savedReadAt: null, machine: { label: "L", reachable: true } }),
    ).toBe(null);
    expect(taskReadOnlyReason({ savedReadAt: null, machine: undefined })).toContain("Its machine");
    expect(
      taskReadOnlyReason({ savedReadAt: 1, machine: { label: "L", reachable: true } }),
    ).toContain("Refresh the task");
  });

  it("says what a chat starts with", () => {
    expect(taskChatHint(task("a"))).toBeNull();
    expect(taskChatHint(task("a", { files: [FILE] }))).toContain("and gets its files.");
    expect(taskChatHint(task("a", { state: "done" }))).toContain("Reopen");
  });

  it("reads a link prompt's answer", () => {
    expect(linkFromPrompt("branch", " fix/queue ")).toEqual({
      link: { kind: "branch", name: "fix/queue" },
    });
    expect(linkFromPrompt("branch", "two words")).toEqual({ problem: null });
    expect(linkFromPrompt("paste", "https://example.com/page")).toHaveProperty("link.kind", "url");
    expect(linkFromPrompt("paste", "nothing")).toHaveProperty("problem.title", "Not a link");
  });
});
