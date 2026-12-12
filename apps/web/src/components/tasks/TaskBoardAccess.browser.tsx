import "../../index.css";
import {
  recordWsConnectionClosed,
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "@ryco/client-runtime/rpc";
import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import {
  applySavedTaskList,
  boundSavedTaskList,
} from "@ryco/client-runtime/state/tasks/savedTaskList";
import { EnvironmentId, LocalTaskError, type LocalTaskUpdateInput } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import { TaskBoard } from "./TaskBoard";
import { ThreadGroups } from "./ThreadGroups";
import { task } from "./taskBoard.testUtils";

const catalogListeners = new Set<() => void>();
const machines = [
  "Owner",
  "Viewer",
  "Denied",
  "Unsupported",
  "Detached",
  "Asleep",
  "Recovering",
  "Offline",
];
const catalog = {
  nodes: machines.map((label) => ({
    environmentId: EnvironmentId.make(label),
    label,
    presence: label === "Offline" ? "offline" : "online",
  })),
  ownerEnvironmentIds: new Set(machines.filter((id) => id !== "Viewer")),
};
const offline = EnvironmentId.make("Offline");
const owner = EnvironmentId.make("Owner");
const readCatalog = vi.fn(() => catalog);
let groupsSupported = true;
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ state: { matches: [] }, navigate: vi.fn() }),
}));
vi.mock("../../hooks/useChatsAvailability", () => ({
  useEnvironmentServerConfigSelector: () => groupsSupported,
}));

vi.mock("../../sharingMode", async () => {
  const { SHARING_PRIVACY_OFF } = await import("@ryco/client-runtime/state/threads");
  return { useSharingPrivacy: () => SHARING_PRIVACY_OFF };
});
vi.mock("../../store", () => import("@ryco/client-runtime/state/threads"));
vi.mock("../ui/toast", () => ({ stackedThreadToast: vi.fn(), toastManager: { add: vi.fn() } }));

vi.mock("../../environments/nodeCatalog", () => ({
  readNodeCatalogSnapshot: () => readCatalog(),
  subscribeNodeCatalog: (listener: () => void) => {
    catalogListeners.add(listener);
    return () => catalogListeners.delete(listener);
  },
}));

vi.mock("../../environments/nodeServerConfig", () => ({
  readNodeServerConfig: (id: EnvironmentId) => ({
    environment: {
      capabilities: {
        localTasks: id !== "Unsupported",
        localTaskAssignees: true,
        localTaskThreadGroups: groupsSupported,
      },
    },
  }),
}));

vi.mock("../../hostedHub/capabilities", () => ({
  useHostedRpcCapability: () => ({ allowed: true }),
  subscribeHostedRpcCapabilities: () => () => undefined,
  readHostedRpcCapability: (_: string, id: EnvironmentId) => ({
    kind: id === "Denied" ? "role" : id === "Recovering" ? "unready" : "allowed",
    allowed: id !== "Denied" && id !== "Recovering",
  }),
}));

let shell: object | null = {};
const readinessListeners = new Set<() => void>();
function replaceShell(next: object | null) {
  shell = next;
  for (const listener of readinessListeners) listener();
}
const subscribeReadiness = (listener: () => void) => {
  readinessListeners.add(listener);
  return () => readinessListeners.delete(listener);
};
const connection = {
  client: {},
  shellSnapshotReadiness: { read: () => shell, subscribe: subscribeReadiness },
  sessionReadiness: { read: () => shell !== null, subscribe: subscribeReadiness },
};
const listConnections = vi.fn(() => [connection]);
vi.mock("../../environments/runtime", () => ({
  listEnvironmentConnections: () => listConnections(),
  subscribeEnvironmentConnections: () => () => undefined,
  readEnvironmentConnection: (id: EnvironmentId) => (id === "Detached" ? null : connection),
}));

const listLocalTasks = vi.fn(async () => ({ tasks: [task("Work in progress")], nextCursor: null }));
const lookup = vi.fn((_id: EnvironmentId) => ({ server: { listLocalTasks } }));
const getLocalTask = vi.fn();
const save = vi.fn(async (_id: EnvironmentId, input: LocalTaskUpdateInput) =>
  task(input.taskId, {
    state: input.state ?? "todo",
    title: input.title ?? "other",
    assignee: input.assignee ?? null,
    revision: input.expectedRevision + 1,
  }),
);
vi.mock("../../environmentApi", () => ({
  readEnvironmentApi: (id: EnvironmentId) => ({
    server: { getLocalTask, updateLocalTask: (input: LocalTaskUpdateInput) => save(id, input) },
  }),
  readEnvironmentApiForConnection: (id: EnvironmentId) => lookup(id),
}));

afterEach(() => {
  groupsSupported = true;
  shell = {};
  readCatalog.mockReset();
  listConnections.mockClear();
  save.mockReset();
  getLocalTask.mockReset();
  lookup.mockReset();
  listLocalTasks.mockClear();
  resetWsConnectionStateForTests();
  useLocalTasksStore.setState({ byEnvironment: {}, forbidden: {} });
});

it("switches 20 times across three live machines and one saved list without waking or rereading them", async () => {
  await page.viewport(1_420, 820);
  const live = ["Laptop", "Studio", "Runner"].map((id) => EnvironmentId.make(id));
  const ids = [...live, offline];
  const result = (id: EnvironmentId) => ({
    tasks: [task("same-id", { title: `Release from ${id}` })],
    nextCursor: null,
  });
  readCatalog.mockReturnValue({
    nodes: ids.map((environmentId) => ({
      environmentId,
      label: environmentId,
      presence: environmentId === offline ? "offline" : "online",
    })),
    ownerEnvironmentIds: new Set(ids),
  });
  const reads = new Map(live.map((id) => [id, vi.fn(async () => result(id))]));
  lookup.mockImplementation((id) => ({ server: { listLocalTasks: reads.get(id)! } }));
  for (const environmentId of live) recordWsConnectionOpened({ environmentId });
  const screen = await render(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  await expect.element(page.getByText("3 of 4 connected")).toBeVisible();
  expect(
    applySavedTaskList(
      useLocalTasksStore,
      offline,
      boundSavedTaskList(result(offline).tasks, Date.now() - 60_000)!,
    ),
  ).toBe(true);
  const card = page.getByText(/^Release from /u);
  await expect.poll(() => card.elements().length).toBe(4);
  const filter = page.getByRole("combobox", { name: "All machines" });
  for (let i = 0; i < 20; i++) {
    const id = ids[i % ids.length]!;
    await filter.selectOptions(id);
    await expect.element(card).toHaveTextContent(`Release from ${id}`);
    expect(card.elements()).toHaveLength(1);
  }
  // An offline selection must remain a passive snapshot retain.
  expect(lookup.mock.calls.some(([id]) => id === offline)).toBe(false);
  for (const read of reads.values()) expect(read).toHaveBeenCalledOnce();
  await screen.unmount();
  await expect.poll(() => Object.keys(useLocalTasksStore.getState().byEnvironment)).toEqual([]);
  expect(catalogListeners.size).toBe(0);
});

it("reads only authorized, registered, connected owners and drops a denied machine without waking others", async () => {
  await page.viewport(1_420, 820);
  for (const node of catalog.nodes) {
    if (node.label !== "Asleep") recordWsConnectionOpened({ environmentId: node.environmentId });
  }
  const screen = await render(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  await expect.element(page.getByText("Work in progress")).toBeVisible();
  expect(lookup.mock.calls.map(([id]) => id)).toEqual([owner]);
  expect(listLocalTasks).toHaveBeenCalledOnce();
  const retained = () => Object.keys(useLocalTasksStore.getState().byEnvironment).toSorted();
  expect(retained()).toEqual(["Asleep", "Detached", "Offline", "Owner", "Recovering"]);
  expect(
    applySavedTaskList(
      useLocalTasksStore,
      offline,
      boundSavedTaskList([task("Stale but useful")], 5000)!,
    ),
  ).toBe(true);
  await expect.element(page.getByText("Stale but useful")).toBeVisible();
  await expect.element(page.getByText("1 of 5 connected")).toBeVisible();
  recordWsConnectionClosed({ code: 1006, reason: "Disconnected" }, { environmentId: owner });
  await expect.element(page.getByText("0 of 5 connected")).toBeVisible();
  await expect.element(page.getByText("Work in progress")).toBeVisible();
  useLocalTasksStore.getState().setError(owner, { kind: "forbidden", message: "Denied" });
  await expect.element(page.getByText("Work in progress")).not.toBeInTheDocument();
  recordWsConnectionOpened({ environmentId: owner });
  await expect.element(page.getByText("0 of 4 connected")).toBeVisible();
  expect(listLocalTasks).toHaveBeenCalledOnce();
  await screen.unmount();
  await expect.poll(retained).toEqual([]);
  expect(catalogListeners.size).toBe(0);
});

function connectedOwners() {
  const ids = ["Studio", "Laptop"].map((id) => EnvironmentId.make(id));
  readCatalog.mockReturnValue({
    nodes: ids.map((environmentId) => ({
      environmentId,
      label: environmentId,
      presence: "online",
      canMutate: true,
    })),
    ownerEnvironmentIds: new Set(ids),
  });
  lookup.mockImplementation((id) => ({
    server: {
      listLocalTasks: vi.fn(async () => ({
        tasks: [task("same", { title: "Work at " + id })],
        nextCursor: null,
      })),
    },
  }));
  for (const environmentId of ids) recordWsConnectionOpened({ environmentId });
  return ids;
}

it("keeps a group search on a node conflict and never retries against another revision", async () => {
  const [studio] = connectedOwners();
  const row = task("audit", { title: "Security audit", revision: 2 });
  useLocalTasksStore.getState().applyList(studio!, [row], { since: 0, readAt: 1 });
  getLocalTask.mockResolvedValueOnce({ ...row, revision: 3, threadGroup: "pinned" });
  save.mockRejectedValueOnce(
    new LocalTaskError({ reason: "conflict", message: "Edited elsewhere." }),
  );
  const screen = await render(<ThreadGroups environmentId={studio!} />);
  const search = page.getByLabelText("Group or task name");
  await userEvent.fill(search, "audit");
  await page.getByRole("button", { name: "Security audit" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Task changed. Review the current group before editing again.");
  await expect.element(search).toHaveValue("audit");
  expect(save).toHaveBeenCalledExactlyOnceWith(studio, {
    taskId: "audit",
    expectedRevision: 2,
    threadGroup: "listed",
  });
  expect(getLocalTask).not.toHaveBeenCalled();
  await screen.unmount();
  expect(readinessListeners.size).toBe(0);
  expect(listConnections).not.toHaveBeenCalled();
});

it("rechecks live group support on press and never edits a truncated list or interrupted connection", async () => {
  const [studio] = connectedOwners();
  const row = task("release", { threadGroup: "listed" });
  const publish = (truncated: boolean) =>
    useLocalTasksStore.getState().applyList(studio!, [row], {
      since: 0,
      readAt: Date.now(),
      coveredThrough: truncated ? row.taskId : null,
    });
  publish(true);
  const screen = await render(<ThreadGroups environmentId={studio!} />);
  const pin = page.getByRole("button", { name: "Pin group" });
  await expect.element(pin).toBeDisabled();
  publish(false);
  await expect.element(pin).toBeEnabled();
  groupsSupported = false;
  await pin.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("This machine is unavailable for editing.");
  groupsSupported = true;
  replaceShell(null);
  await expect.element(pin).toBeDisabled();
  replaceShell({});
  await expect.element(pin).toBeEnabled();
  expect(save).not.toHaveBeenCalled();
  save.mockResolvedValueOnce({ ...row, revision: 2, threadGroup: "pinned" });
  await pin.click();
  await expect.element(page.getByRole("button", { name: "Unpin group" })).toBeEnabled();
  expect(save).toHaveBeenCalledExactlyOnceWith(studio, {
    taskId: "release",
    expectedRevision: 1,
    threadGroup: "pinned",
  });
  await screen.unmount();
});

it("edits only the pinned card and filters by the newly assigned name", async () => {
  await page.viewport(1420, 820);
  connectedOwners();
  const screen = await render(
    <TaskBoard search={{ view: "board", env: "Studio", task: "same" }} onSearchChange={vi.fn()} />,
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Edit task" }).click();
  await userEvent.fill(dialog.getByRole("textbox", { name: "Title" }), "Document release");
  const assignee = dialog.getByRole("textbox", { name: /Assignee/ });
  await userEvent.fill(assignee, "Ada\tLovelace");
  await expect.element(assignee).toHaveValue("Ada Lovelace");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect.element(dialog.getByText("Assignee · Ada Lovelace")).toBeVisible();
  expect(save).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith(
    "Studio",
    expect.objectContaining({
      taskId: "same",
      expectedRevision: 1,
      title: "Document release",
      assignee: "Ada Lovelace",
    }),
  );
  await screen.rerender(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  await page.getByRole("combobox", { name: "All assignees" }).selectOptions("name:Ada Lovelace");
  await expect.element(page.getByText("Work at Laptop")).not.toBeInTheDocument();
  await expect.element(page.getByText("Document release")).toBeVisible();
  // A second device clears the only remaining assignment to Ada.
  useLocalTasksStore
    .getState()
    .applyTask(
      EnvironmentId.make("Studio"),
      task("same", { title: "Document release", revision: 3, assignee: null }),
    );
  await expect.element(page.getByText("Work at Laptop")).toBeVisible();
  await expect.element(page.getByText("Document release")).toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "All assignees" })).toHaveValue("");
  expect(save).toHaveBeenCalledOnce();
  await screen.unmount();
});

async function reviewBothCards() {
  await page.getByRole("button", { name: "Select tasks" }).click();
  await page.getByText("Work at Studio").click();
  await page.getByText("Work at Laptop").click();
  await page.getByRole("button", { name: "Review selection (2)" }).click();
  return page.getByRole("dialog");
}

it("shows the normalized pasted assignee before applying it on both machines", async () => {
  await page.viewport(1420, 820);
  connectedOwners();
  const screen = await render(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  const dialog = await reviewBothCards();
  await dialog.getByRole("combobox", { name: "Action" }).selectOptions("assign");
  const assignee = dialog.getByRole("textbox", { name: /Assignee/ });
  await userEvent.fill(assignee, "Grace\t\u0085Hopper");
  await expect.element(assignee).toHaveValue("Grace Hopper");
  expect(save).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await expect.poll(() => dialog.getByText("Saved", { exact: true }).elements().length).toBe(2);
  const assignment = { taskId: "same", expectedRevision: 1, assignee: "Grace Hopper" };
  expect(save.mock.calls).toEqual([
    ["Studio", assignment],
    ["Laptop", assignment],
  ]);
  await screen.unmount();
});

function holdFirstSave() {
  let release!: () => void;
  const first = new Promise<void>((done) => {
    release = done;
  });
  save.mockImplementationOnce(async (_id, input) => {
    await first;
    return task(input.taskId, { revision: 2, state: "done" });
  });
  return release;
}

it("retains a concurrent reopen on a task that needed no change when the batch started", async () => {
  await page.viewport(1420, 820);
  const [, laptop] = connectedOwners();
  const release = holdFirstSave();
  const screen = await render(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  await expect.element(page.getByText("Work at Laptop")).toBeVisible();
  const updateLaptop = (state: "todo" | "done", revision: number) =>
    useLocalTasksStore
      .getState()
      .applyTask(laptop!, task("same", { title: "Work at Laptop", revision, state }));
  updateLaptop("done", 2);
  const dialog = await reviewBothCards();
  await expect.element(dialog.getByText("No change needed")).toBeVisible();
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  updateLaptop("todo", 3);
  await expect.element(dialog.getByText(/Task changed/)).toBeVisible();
  release();
  await expect.element(dialog.getByText("Saved", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText(/Task changed/)).toBeVisible();
  expect(dialog.getByText("No change needed").elements()).toHaveLength(0);
  expect(save).toHaveBeenCalledExactlyOnceWith("Studio", {
    taskId: "same",
    expectedRevision: 1,
    state: "done",
  });
  await screen.unmount();
});

it("checks revisions again on bulk save and reports each machine separately", async () => {
  await page.viewport(1420, 820);
  connectedOwners();
  const screen = await render(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  const dialog = await reviewBothCards();
  useLocalTasksStore
    .getState()
    .applyTask(EnvironmentId.make("Laptop"), task("same", { revision: 2, title: "New work" }));
  await expect.element(dialog.getByText(/Task changed/)).toBeVisible();
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await expect.element(dialog.getByText("Saved", { exact: true })).toBeVisible();
  expect(save).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith("Studio", {
    taskId: "same",
    expectedRevision: 1,
    state: "done",
  });
  await screen.unmount();
});

it("stops a batch when the user leaves the board during its first request", async () => {
  await page.viewport(1420, 820);
  connectedOwners();
  const release = holdFirstSave();
  const screen = await render(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  await reviewBothCards();
  await page.getByRole("button", { name: "Apply changes" }).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  await screen.unmount();
  release();
  await new Promise((done) => window.setTimeout(done, 0));
  expect(save).toHaveBeenCalledOnce();
});

it("keeps a form pinned across a reconnect in place and releases readiness subscriptions", async () => {
  await page.viewport(1420, 820);
  connectedOwners();
  const screen = await render(
    <TaskBoard search={{ view: "board", env: "Studio", task: "same" }} onSearchChange={vi.fn()} />,
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Edit task" }).click();
  await userEvent.fill(dialog.getByRole("textbox", { name: "Title" }), "Old form");
  const submit = dialog.getByRole("button", { name: "Save changes" });
  await expect.element(submit).toBeEnabled();
  replaceShell(null);
  await expect.element(submit).toBeDisabled();
  replaceShell({});
  await expect.element(dialog.getByText("Machine unavailable for editing")).toBeVisible();
  await expect.element(submit).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
  await screen.unmount();
  expect(readinessListeners.size).toBe(0);
});

it("does not deliver the next selected task on a different socket attempt", async () => {
  await page.viewport(1420, 820);
  connectedOwners();
  const release = holdFirstSave();
  const screen = await render(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  const dialog = await reviewBothCards();
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  replaceShell({});
  release();
  await expect.element(dialog.getByText("Saved", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Machine unavailable for editing")).toBeVisible();
  expect(save).toHaveBeenCalledOnce();
  await screen.unmount();
});

it("forgets a denied selection even after the same row becomes authorized again", async () => {
  await page.viewport(1420, 820);
  connectedOwners();
  const screen = await render(<TaskBoard search={{ view: "board" }} onSearchChange={vi.fn()} />);
  const dialog = await reviewBothCards();
  const laptop = EnvironmentId.make("Laptop");
  useLocalTasksStore.getState().setError(laptop, { kind: "forbidden", message: "Denied" });
  await expect.element(dialog.getByText(/Work at Laptop/)).not.toBeInTheDocument();
  useLocalTasksStore
    .getState()
    .applyList(laptop, [task("same", { title: "Work at Laptop" })], { readAt: 1, since: 0 });
  await expect.element(page.getByText("Work at Laptop", { exact: true })).toBeInTheDocument();
  expect(dialog.getByText(/Work at Laptop/).elements()).toHaveLength(0);
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await expect.element(dialog.getByText("Saved", { exact: true })).toBeVisible();
  expect(save.mock.calls.map(([id]) => id)).toEqual(["Studio"]);
  await screen.unmount();
});

it("blocks a stale form after another device edits the same task", async () => {
  await page.viewport(1420, 820);
  connectedOwners();
  const screen = await render(
    <TaskBoard search={{ view: "board", env: "Studio", task: "same" }} onSearchChange={vi.fn()} />,
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Edit task" }).click();
  await userEvent.fill(dialog.getByRole("textbox", { name: "Title" }), "Pending");
  useLocalTasksStore
    .getState()
    .applyTask(
      EnvironmentId.make("Studio"),
      task("same", { revision: 2, title: "Concurrent edit" }),
    );
  await expect.element(dialog.getByText(/Task changed/)).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await expect.element(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Pending");
  expect(save).not.toHaveBeenCalled();
  await screen.unmount();
});
