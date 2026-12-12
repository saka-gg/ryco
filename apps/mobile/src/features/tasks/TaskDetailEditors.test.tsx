import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import type { LocalTaskView } from "@ryco/client-runtime/state/tasks";
import { EnvironmentId, ThreadId } from "@ryco/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const ui = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  actions: new Map<string, () => void>(),
  inputs: new Map<string, (text: string) => void>(),
  session: {},
  setAssignee: vi.fn(async () => "saved"),
  edit: vi.fn(),
  summaries: vi.fn(),
}));

// Keep hook state across simulated presses in this suite's node-only native adapter.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(initial: T) => {
    const index = ui.index++;
    if (!(index in ui.slots)) ui.slots[index] = initial;
    return [
      ui.slots[index],
      (next: T) => {
        ui.slots[index] = next;
      },
    ];
  },
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: (props: {
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
    children: ReactNode;
  }) => {
    if (props.onPress && !props.disabled)
      ui.actions.set(
        props.accessibilityLabel ?? renderToStaticMarkup(<>{props.children}</>),
        props.onPress,
      );
    return <>{props.children}</>;
  },
  TextInput: (props: {
    accessibilityLabel: string;
    editable?: boolean;
    value: string;
    onChangeText: (text: string) => void;
  }) => {
    if (props.editable !== false) ui.inputs.set(props.accessibilityLabel, props.onChangeText);
    return <span>{props.value}</span>;
  },
}));
vi.mock("../../components/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("../../components/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../lib/useThemeColor", () => ({ useThemeColor: () => "#333333" }));
vi.mock("../../connection/environmentApi", () => ({ readEnvironmentSession: () => ui.session }));
vi.mock("../../state/sharingMode", () => ({
  useSharingPrivacy: () => ({ active: true, privateTagKeys: new Set(["private"]) }),
}));
vi.mock("../../state/threadsRuntime", () => ({
  useStore: (select: (state: object) => unknown) => select({}),
  selectEnvironmentState: (_state: unknown, id: string) => ({
    sidebarThreadSummaryById: ui.summaries(id),
    projectById: {},
  }),
  selectEnvironmentShellLive: () => true,
}));
vi.mock("./taskActions", () => ({ setTaskAssignee: ui.setAssignee, editTaskGroup: ui.edit }));

import { TaskAssigneeField } from "./TaskAssigneeField";
import { TaskGroupEditor } from "./TaskGroupEditor";

const environmentId = EnvironmentId.make("laptop");
const studio = EnvironmentId.make("studio");
const threadId = ThreadId.make("one");
const otherId = ThreadId.make("two");
const task: LocalTaskView = {
  taskId: "release",
  revision: 2,
  title: "Release",
  notes: "",
  priority: "normal",
  projectId: null,
  dueAt: null,
  assignee: "James",
  threadGroup: "pinned",
  createdAt: "2026-10-10T00:00:00Z",
  updatedAt: "2026-10-10T00:00:00Z",
  status: "todo",
  state: "todo",
  creating: false,
  saving: false,
  delegations: [],
  optimisticStarts: [],
  files: [],
  links: [
    { kind: "thread", threadId },
    { kind: "thread", threadId: otherId },
  ],
};
const owner = {
  environmentId,
  label: "Laptop",
  reachable: true,
  connected: true,
  groupAccess: "write",
} as const;

function render(element: ReactNode) {
  ui.index = 0;
  ui.actions.clear();
  ui.inputs.clear();
  return renderToStaticMarkup(<>{element}</>);
}

describe("task detail controls", () => {
  beforeEach(() => {
    ui.slots = [];
    vi.clearAllMocks();
  });
  it("submits a label only after a deliberate press, and offers clear", async () => {
    const view = (editable = true) =>
      render(<TaskAssigneeField task={task} environmentId={environmentId} editable={editable} />);
    expect(view(false)).toContain("James");
    expect(ui.actions.has("Edit assignee")).toBe(false);
    expect(view()).toContain("Local task label only");
    ui.actions.get("Edit assignee")!();
    view();
    ui.inputs.get("Assignee label")!("Ada\nLovelace");
    view();
    expect(ui.setAssignee).not.toHaveBeenCalled();
    ui.actions.get("Save assignee")!();
    expect(ui.setAssignee).toHaveBeenCalledExactlyOnceWith(
      environmentId,
      task,
      "Ada Lovelace",
      ui.session,
    );
    await Promise.resolve();
    view();
    ui.actions.get("Edit assignee")!();
    view();
    ui.actions.get("Clear assignee")!();
    expect(ui.setAssignee).toHaveBeenLastCalledWith(environmentId, task, "", ui.session);
  });
  it.each(["changed", "unconfirmed", "rejected"])(
    "preserves the label when a save is %s and blocks another submission",
    async (outcome) => {
      const view = (editable = true) =>
        render(<TaskAssigneeField task={task} environmentId={environmentId} editable={editable} />);
      view();
      ui.actions.get("Edit assignee")!();
      view();
      ui.inputs.get("Assignee label")!("Ada");
      view();
      const session = ui.session;
      ui.session = {};
      const answer = Promise.withResolvers<string>();
      ui.setAssignee.mockReturnValueOnce(answer.promise);
      const save = ui.actions.get("Save assignee")!;
      save();
      save();
      expect(ui.setAssignee).toHaveBeenCalledExactlyOnceWith(environmentId, task, "Ada", session);
      expect(view(false)).toContain("Saving");
      expect(ui.actions.size).toBe(0);
      if (outcome === "rejected") {
        answer.reject(new Error("Connection interrupted"));
        await expect(answer.promise).rejects.toThrow("Connection interrupted");
      } else {
        answer.resolve(outcome);
        await answer.promise;
      }
      const content = view();
      expect(content).toContain(outcome === "changed" ? "This task changed" : "Save not confirmed");
      expect(content).toContain("Ada");
      expect([...ui.actions.keys()]).toEqual(["Cancel"]);
    },
  );
  it("protects the newer label when another device edits the task", () => {
    const view = (value: LocalTaskView) =>
      render(<TaskAssigneeField task={value} environmentId={environmentId} editable />);
    view(task);
    ui.actions.get("Edit assignee")!();
    view(task);
    ui.inputs.get("Assignee label")!("Old");
    const updated = { ...task, revision: 3, assignee: "New" };
    expect(view(updated)).toContain("This task changed");
    expect([...ui.actions.keys()]).toEqual(["Cancel"]);
    ui.actions.get("Cancel")!();
    expect(view(updated)).toContain("New");
    expect(ui.setAssignee).not.toHaveBeenCalled();
  });
  it("lazily searches connected chats and dispatches scoped add, move and unlink presses", () => {
    const row = {
      id: threadId,
      title: "Review",
      environmentId,
      createdAt: task.createdAt,
      archivedAt: null,
      latestTurn: null,
      session: null,
    };
    ui.summaries.mockImplementation((id) =>
      id === studio
        ? {
            [threadId]: { ...row, environmentId: studio, title: "Feedback" },
            [otherId]: {
              ...row,
              id: otherId,
              environmentId: studio,
              tags: ["Private"],
              title: "Confidential",
            },
          }
        : { [threadId]: row, [otherId]: { ...row, id: otherId, title: "Integrate" } },
    );
    const view = (editable = true) =>
      render(
        <TaskGroupEditor
          task={task}
          owner={owner}
          machines={[
            owner,
            { ...owner, environmentId: studio, label: "Studio", groupAccess: "read" },
            {
              environmentId: EnvironmentId.make("offline"),
              label: "Offline",
              reachable: false,
              connected: false,
            },
          ]}
          editable={editable}
        />,
      );
    view();
    expect(ui.summaries).not.toHaveBeenCalled();
    ui.actions.get("Manage threads")!();
    const text = view();
    expect(text).toContain("Feedback");
    expect(text).not.toContain("Confidential");
    expect(ui.summaries).not.toHaveBeenCalledWith("offline");
    expect(ui.actions.has("Move Review up")).toBe(false);
    ui.actions.get("Move Review down")!();
    ui.actions.get("Unlink Review from task")!();
    ui.inputs.get("Find a thread")!("another");
    expect(view()).not.toContain("Feedback");
    ui.inputs.get("Find a thread")!("STUDIO");
    view();
    ui.actions.get("Link Feedback from Studio")!();
    const key = scopedThreadKey({ environmentId, threadId });
    expect(ui.edit.mock.calls).toEqual([
      [environmentId, task, { kind: "down", key }],
      [environmentId, task, { kind: "remove", key }],
      [environmentId, task, { kind: "add", ref: { environmentId: studio, threadId } }],
    ]);
    view(false);
    expect([...ui.actions.keys()]).toEqual(["Hide thread editor"]);
  });
});
