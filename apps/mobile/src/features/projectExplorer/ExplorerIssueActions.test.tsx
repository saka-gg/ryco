import { selectTaskView, useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import {
  EnvironmentId,
  ProjectId,
  type LocalTask,
  type LocalTaskCreateInput,
  type NodeSessionRole,
  type SourceControlIssueDetail,
  type WorkItemDetail,
} from "@ryco/contracts";
import * as Option from "effect/Option";
import { isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  issueDetailQuery,
  workItemDetailQuery,
  resetProjectExplorerAtomsForTests,
} from "../../rpc/projectExplorerAtoms";
import { ExplorerIssueActions } from "./ExplorerIssueActions";
import { ensureExplorerIssueTask, type TaskIssueSource } from "./issueTaskAction";
import { useExplorerChange } from "./useExplorerChange";

// Drive the real detail caches, action, shared task writer and route helper.
// Replace the native views, current machine and host calls at their boundaries.
const runtime = vi.hoisted(() => ({
  session: {},
  role: "owner" as NodeSessionRole | undefined,
  ready: true,
  allowed: true,
  focused: true,
  capabilities: { localTasks: true, localTaskIssueCreation: true } as {
    localTasks?: boolean;
    localTaskIssueCreation?: boolean;
  },
  cwd: "/repo",
  projectKind: "project",
  getIssue: vi.fn<() => Promise<SourceControlIssueDetail>>(),
  getItem: vi.fn<() => Promise<WorkItemDetail>>(),
  create: vi.fn<(input: LocalTaskCreateInput) => Promise<LocalTask>>(),
  update: vi.fn(),
  failure: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(initial: T) => [initial, vi.fn()],
  useRef: <T,>(value: T) => ({ current: value }),
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: {},
  useNavigation: () => ({ isFocused: () => runtime.focused, navigate: runtime.navigate }),
}));
vi.mock("react-native", () => ({ View: "View", Alert: {} }));
vi.mock("./ProjectExplorerParts", () => ({ CardButton: "CardButton" }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "request-id" }));
vi.mock("@ryco/mobile-core/features/tasks/model/taskUndo", () => ({ offerTaskUndo: vi.fn() }));
vi.mock("../../state/sharingMode", () => ({ readSharingPrivacy: vi.fn() }));
vi.mock("../../connection/environmentApi", () => ({
  readEnvironmentSession: () => runtime.session,
  readRpcClient: () => ({
    sourceControl: { getIssue: runtime.getIssue },
    workItems: { get: runtime.getItem },
  }),
}));
vi.mock("../../connection/nodeMethodCapability", () => ({
  mobileNodeMethodCapability: () => ({ allowed: runtime.allowed }),
}));
vi.mock("@ryco/mobile-core/connection/environmentMutationReady", () => ({
  readEnvironmentMutationReady: () => runtime.ready,
}));
vi.mock("../../state/environmentServerConfigs", () => ({
  readEnvironmentServerConfig: () => ({ environment: { capabilities: runtime.capabilities } }),
  useEnvironmentServerConfigs: () =>
    new Map([["phone", { environment: { capabilities: runtime.capabilities } }]]),
}));
vi.mock("../../state/threadsRuntime", () => ({
  selectProjectByRef: () => ({
    environmentId: "phone",
    id: "project",
    cwd: runtime.cwd,
    kind: runtime.projectKind,
  }),
  useStore: Object.assign((select: (state: object) => unknown) => select({}), {
    getState: () => ({}),
  }),
}));
vi.mock("../../providers/ConnectionRegistryProvider", () => ({
  useConnectionRegistry: () => ({ driver: {} }),
}));
vi.mock("@ryco/client-runtime/state/composer", () => ({
  captureReviewedSendReadiness: () => () => undefined,
}));
vi.mock("../home/useHomeEnvironments", () => ({
  useHomeEnvironments: () => [
    {
      environmentId: "phone",
      connectionState: "connected",
      role: runtime.role,
      shellCurrent: true,
      mutationReady: runtime.ready,
    },
  ],
}));
vi.mock("@ryco/client-runtime/state/tasks", async (importOriginal) => {
  const tasks = await importOriginal<typeof import("@ryco/client-runtime/state/tasks")>();
  const store = tasks.useLocalTasksStore;
  const selectStore = (select: (state: ReturnType<typeof store.getState>) => unknown) =>
    select(store.getState());
  return { ...tasks, useLocalTasksStore: Object.assign(selectStore, store) };
});
vi.mock("../tasks/tasksRuntime", async () => {
  const { createLocalTaskWriter } = await import("@ryco/client-runtime/state/tasks");
  const mobileLocalTaskWriter = (environmentId: EnvironmentId) =>
    createLocalTaskWriter({
      environmentId,
      api: { createLocalTask: runtime.create, updateLocalTask: runtime.update },
      onError: runtime.failure,
    });
  return { mobileLocalTaskWriter, taskRuntime: { mobileLocalTaskWriter } };
});

const environmentId = EnvironmentId.make("phone");
const projectId = ProjectId.make("project");
const scope = { environmentId, projectId };
const repository = { environmentId, number: 8, cwd: "/repo" };
const workItem = { ...scope, key: "OPS-8" };
const issue: SourceControlIssueDetail = {
  provider: "github",
  number: 8,
  title: "Fix sign-in",
  url: "https://github.com/acme/app/issues/8",
  state: "open",
  updatedAt: Option.none(),
  body: "Already included by the issue attachment.",
  comments: [],
  truncated: false,
};
const jira: WorkItemDetail = {
  provider: "jira",
  key: "OPS-8",
  title: "Revisit permissions",
  url: "https://acme.example/jira/browse/OPS-8",
  state: "open",
  assignee: null,
  updatedAt: Option.none(),
  description: "  One note  ",
  comments: [],
  transitions: [],
  linkedChangeRequests: [],
  editableFields: [],
  activity: [],
  truncated: false,
};
function repoSource() {
  const state = issueDetailQuery.getSnapshot(issueDetailQuery.keyOf(repository));
  return {
    kind: "repository",
    number: 8,
    cwd: repository.cwd,
    read: { ...state, isCurrent: true },
  } as const;
}
function jiraSource() {
  const state = workItemDetailQuery.getSnapshot(workItemDetailQuery.keyOf(workItem));
  return { kind: "jira", key: workItem.key, read: { ...state, isCurrent: true } } as const;
}
function render(source: TaskIssueSource = repoSource()) {
  const change = useExplorerChange(environmentId);
  const tree = ExplorerIssueActions({ ...scope, source, change, onComment: null });
  const children: unknown = tree?.props.children;
  if (!Array.isArray(children)) return undefined;
  for (const node of children) {
    if (
      isValidElement<{ label: string; disabled: boolean; onPress: () => void }>(node) &&
      node.props.label === "Add to Tasks"
    )
      return node.props;
  }
  return undefined;
}
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const stops: Array<() => void> = [];
beforeEach(async () => {
  vi.clearAllMocks();
  runtime.session = {};
  runtime.ready = true;
  runtime.focused = true;
  runtime.allowed = true;
  runtime.role = "owner";
  runtime.capabilities = { localTasks: true, localTaskIssueCreation: true };
  runtime.projectKind = "project";
  runtime.cwd = repository.cwd;
  runtime.getIssue.mockResolvedValue(issue);
  runtime.getItem.mockResolvedValue(jira);
  runtime.create.mockImplementation(async ({ ensureIssue, ...input }) => ({
    ...input,
    taskId: "existing-id",
    revision: 4,
    links: ensureIssue ? [ensureIssue] : [],
    files: [],
    status: "todo",
    state: "todo",
    createdAt: "2026-10-17T00:00:00Z",
    updatedAt: "2026-10-17T00:00:00Z",
    delegations: [],
  }));
  stops.push(issueDetailQuery.watch(repository), workItemDetailQuery.watch(workItem));
  await flush();
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  resetProjectExplorerAtomsForTests();
  useLocalTasksStore.setState({ byEnvironment: {}, forbidden: {} });
});

describe("adding an issue to a task on its owner", () => {
  it("sends one atomic creation even on a double tap and opens the returned task ID", async () => {
    const button = render()!;
    expect(button.disabled).toBe(false);
    expect(runtime.create).not.toHaveBeenCalled();
    button.onPress();
    button.onPress();
    await flush();
    expect(runtime.create).toHaveBeenCalledExactlyOnceWith({
      taskId: "request-id",
      projectId,
      title: "#8 Fix sign-in",
      notes: "",
      priority: "normal",
      dueAt: null,
      ensureIssue: { kind: "issue", number: 8, url: issue.url, title: issue.title },
    });
    expect(runtime.update).not.toHaveBeenCalled();
    expect(
      selectTaskView(useLocalTasksStore.getState(), environmentId, "request-id"),
    ).toBeUndefined();
    expect(
      selectTaskView(useLocalTasksStore.getState(), environmentId, "existing-id")?.projectId,
    ).toBe(projectId);
    expect(runtime.navigate).toHaveBeenCalledExactlyOnceWith("TaskDetail", {
      environmentId,
      taskId: "existing-id",
    });
  });
  it("qualifies Jira by site and preserves its description through the same writer", async () => {
    render(jiraSource())!.onPress();
    await flush();
    expect(runtime.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        projectId,
        title: "OPS-8 Revisit permissions",
        notes: "One note",
        ensureIssue: {
          kind: "workItem",
          provider: "jira",
          key: "OPS-8",
          url: jira.url,
          title: jira.title,
        },
      }),
    );
    expect(runtime.update).not.toHaveBeenCalled();
    expect(runtime.navigate).toHaveBeenCalledExactlyOnceWith("TaskDetail", {
      environmentId,
      taskId: "existing-id",
    });
  });
  it("withholds the action on old, unavailable, non-owner and mismatched sources", () => {
    for (const role of ["client", "operator", "viewer", undefined] as const) {
      runtime.role = role;
      expect(render()).toBeUndefined();
    }
    runtime.role = "owner";
    runtime.ready = false;
    expect(render()).toBeUndefined();
    runtime.ready = true;
    runtime.capabilities = { localTasks: true };
    expect(render()).toBeUndefined();
    runtime.capabilities = { localTaskIssueCreation: true };
    expect(render()).toBeUndefined();
    runtime.capabilities = { localTaskIssueCreation: true, localTasks: true };
    expect(render({ ...repoSource(), number: 9 })).toBeUndefined();
    expect(render({ ...repoSource(), cwd: "/other" })).toBeUndefined();
    expect(render({ ...jiraSource(), key: "OPS-1" })).toBeUndefined();
    expect(
      render({
        ...jiraSource(),
        read: { ...jiraSource().read, data: { ...jira, url: "https://acme.example/browse/OPS-1" } },
      }),
    ).toBeUndefined();
    expect(
      render({ ...repoSource(), read: { ...repoSource().read, isCurrent: false } })?.disabled,
    ).toBe(true);
    runtime.projectKind = "chat";
    expect(render()).toBeUndefined();
    runtime.projectKind = "project";
    useLocalTasksStore.getState().setError(environmentId, { kind: "forbidden", message: "Denied" });
    expect(render()).toBeUndefined();
    expect(runtime.create).not.toHaveBeenCalled();
  });
  it("rejects a stale press after an issue refresh, role loss, disconnect or project change", async () => {
    const source = repoSource();
    const run = () => ensureExplorerIssueTask({ ...scope, source });
    runtime.allowed = false;
    await expect(run()).rejects.toThrow("changed");
    runtime.allowed = true;
    runtime.ready = false;
    await expect(run()).rejects.toThrow("changed");
    runtime.ready = true;
    runtime.capabilities = { localTasks: true };
    await expect(run()).rejects.toThrow("changed");
    runtime.capabilities = { localTasks: true, localTaskIssueCreation: true };
    runtime.cwd = "/other";
    await expect(run()).rejects.toThrow("changed");
    runtime.cwd = repository.cwd;
    runtime.getIssue.mockResolvedValue({ ...issue, title: "Changed" });
    const refreshing = issueDetailQuery.refreshAsync(issueDetailQuery.keyOf(repository));
    await expect(run()).rejects.toThrow("changed");
    await refreshing;
    await expect(run()).rejects.toThrow("changed");
    const fresh = repoSource();
    runtime.session = {};
    await expect(ensureExplorerIssueTask({ ...scope, source: fresh })).rejects.toThrow("changed");
    expect(runtime.create).not.toHaveBeenCalled();
  });
  it("does not navigate a successful answer that arrives after the shell changed", async () => {
    const reply = runtime.create.getMockImplementation()!;
    runtime.create.mockImplementationOnce(async (input) => {
      const task = await reply(input);
      runtime.session = {};
      return task;
    });
    render()!.onPress();
    await flush();
    expect(runtime.create).toHaveBeenCalledOnce();
    expect(runtime.navigate).not.toHaveBeenCalled();
  });

  it("never tries an unlinked fallback after a refusal or navigates a departed screen", async () => {
    runtime.create.mockRejectedValueOnce(new Error("task write denied"));
    render()!.onPress();
    await flush();
    expect(runtime.failure).toHaveBeenCalledOnce();
    expect(runtime.create).toHaveBeenCalledOnce();
    expect(runtime.update).not.toHaveBeenCalled();
    expect(runtime.navigate).not.toHaveBeenCalled();
    const button = render()!;
    button.onPress();
    runtime.focused = false;
    await flush();
    expect(runtime.create).toHaveBeenCalledTimes(2);
    expect(runtime.navigate).not.toHaveBeenCalled();
  });
});
