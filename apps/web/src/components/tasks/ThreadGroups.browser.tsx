import "../../index.css";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { ThreadGroupsView } from "./ThreadGroupsView";
import { groupThreadLink, type GroupTask, type GroupChat } from "@ryco/client-runtime/state/tasks";

const owner = EnvironmentId.make("local");
const threadId = ThreadId.make("shared");
const a = scopeThreadRef(owner, threadId);
const b = scopeThreadRef(EnvironmentId.make("remote"), threadId);
const off = scopeThreadRef(EnvironmentId.make("offline"), threadId);
const chats = new Map<string, GroupChat>([
  [
    scopedThreadKey(a),
    {
      ref: a,
      title: "Backend",
      machine: "Laptop",
      project: "Server",
      status: "running",
      recent: "2026-01-03",
    },
  ],
  [
    scopedThreadKey(b),
    {
      ref: b,
      title: "Frontend",
      machine: "Studio",
      project: "Client",
      status: "needs-you",
      recent: "2026-01-02",
    },
  ],
]);

const group: GroupTask = {
  taskId: "release",
  title: "December release",
  delegations: [],
  revision: 2,
  state: "todo",
  threadGroup: "listed",
  links: [
    groupThreadLink(owner, a),
    { kind: "issue", number: 3 },
    groupThreadLink(owner, b),
    {
      kind: "thread",
      threadId: off.threadId,
      environmentId: off.environmentId,
      machineLabel: "Secret label",
    },
  ],
};
const task: GroupTask = {
  ...group,
  taskId: "audit",
  title: "Security audit",
  threadGroup: "off",
  state: "done",
  links: [],
};

function fixture(readOnly = false, truncated = false) {
  const update = vi.fn();
  const open = vi.fn();
  function App() {
    const [tasks, setTasks] = useState([group, task]);
    return (
      <ThreadGroupsView
        chats={chats}
        tasks={tasks}
        owner={owner}
        ownerName="Laptop"
        truncated={truncated}
        message={readOnly ? "Reconnect to edit groups." : null}
        onOpenThread={open}
        onOpenTask={vi.fn()}
        onCreate={vi.fn()}
        onUpdate={async ({ taskId: id }, patch) => {
          update(id, patch);
          setTasks((old) =>
            old.map((value) => (value.taskId === id ? { ...value, ...patch } : value)),
          );
          return "saved";
        }}
      />
    );
  }
  return { App, update, open };
}

it("keeps duplicate local ids distinct, hides inaccessible metadata and preserves non-chat links", async () => {
  const { App, open, update } = fixture();
  await render(<App />);
  await page.getByRole("button", { name: /December release/ }).click();
  await expect.element(page.getByText("1 needs attention")).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Unavailable thread/ })).toBeDisabled();
  expect(document.body.textContent).not.toContain("Secret label");
  await page.getByRole("button", { name: /^Frontend/ }).click();
  expect(open).toHaveBeenCalledWith(b);
  await page.getByRole("button", { name: "Move Frontend up" }).click();
  expect(update).toHaveBeenCalledWith("release", {
    links: [group.links[2], group.links[1], group.links[0], group.links[3]],
  });
  await page.getByRole("button", { name: "Pin group" }).click();
  expect(update).toHaveBeenLastCalledWith("release", { threadGroup: "pinned" });
  await page.getByRole("button", { name: "Stop grouping" }).click();
  expect(update).toHaveBeenLastCalledWith("release", { threadGroup: "off" });
});

it("groups an existing task without changing its state and only stores scoped references", async () => {
  const { App, update } = fixture();
  await render(<App />);
  await userEvent.fill(page.getByLabelText("Group or task name"), "audit");
  await page.getByRole("button", { name: "Security audit" }).click();
  expect(update).toHaveBeenCalledWith("audit", { threadGroup: "listed" });
  await page.getByRole("button", { name: "Add threads" }).click();
  await userEvent.fill(page.getByLabelText("Find a thread"), "Studio");
  await page.getByRole("button", { name: /Frontend/ }).click();
  expect(update).toHaveBeenLastCalledWith("audit", {
    links: [{ kind: "thread", threadId, environmentId: b.environmentId }],
  });
  await expect.element(page.getByText("Done")).toBeVisible();
});

it("allows inspection but no edits from a saved group", async () => {
  const { App } = fixture(true);
  await render(<App />);
  await page.getByRole("button", { name: /December release/ }).click();
  for (const name of [
    "Add threads",
    "Move Frontend up",
    "Stop grouping",
    "Pin group",
    "New group",
  ]) {
    await expect.element(page.getByRole("button", { name })).toBeDisabled();
  }
});

it("blocks grouping, creation and membership changes on a partial live list", async () => {
  const { App, update } = fixture(false, true);
  await render(<App />);
  await expect.element(page.getByText(/Only part of this machine/)).toBeVisible();
  await page.getByRole("button", { name: /December release/ }).click();
  for (const name of ["Add threads", "Move Frontend up", "Stop grouping", "Pin group"])
    await expect.element(page.getByRole("button", { name })).toBeDisabled();
  await userEvent.fill(page.getByLabelText("Group or task name"), "audit");
  await expect.element(page.getByRole("button", { name: "New group" })).toBeDisabled();
  await expect
    .element(page.getByRole("button", { name: "Security audit" }))
    .not.toBeInTheDocument();
  expect(update).not.toHaveBeenCalled();
});
