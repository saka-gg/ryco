import "../../../index.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { buildTaskBoard } from "../../tasks/taskBoard.logic";
import { PROJECT, source, task, withChat, start } from "../../tasks/taskBoard.testUtils";
import { noFilters } from "./BoardFilters";
import { KanbanEditor } from "./KanbanEditor";
import { KanbanColumns } from "./KanbanColumns";
import { KanbanList } from "./KanbanList";
import { projectBoards } from "./taskLayouts";

const navigate = vi.fn(async (_options: unknown) => undefined);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate }),
}));

const node = withChat(
  source("Studio", [
    task("Release", {
      delegations: [start("needs-you")],
      links: [
        { kind: "issue", number: 5, url: "https://github.com/acme/app/issues/5" },
        { kind: "pr", number: 7, url: "https://github.com/acme/app/pull/7" },
        { kind: "pr", number: 8, url: "https://github.com/other/app/pull/8" },
      ],
    }),
    task("Older"),
  ]),
  "Release test",
  { approval: true, watch: true },
);
const environmentId = node.machine.environmentId;
const checkout: ProjectCheckoutOption = {
  key: "studio",
  cwd: "/ryco",
  projectId: PROJECT,
  environmentId,
  repositoryRemoteUrl: "git@github.com:acme/app.git",
  repositoryProvider: "github",
  isRepresentative: true,
  name: "App",
  environmentLabel: "Studio",
  repositoryKey: "acme/app",
  customAvatarContentHash: null,
};
const board = projectBoards([], buildTaskBoard([node]))[0]!;
const edit = vi.fn();
const clearFilters = vi.fn();
const view = { board, checkout, edit, clearFilters, filters: noFilters };

it("filters the live project tasks and opens matching repository links within the same checkout", async () => {
  const screen = await render(
    <KanbanList {...view} filters={{ ...noFilters, query: "release" }} />,
  );
  try {
    await expect.element(page.getByRole("button", { name: "Older" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Release", exact: true }).click();
    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "card", item: expect.objectContaining({ id: "Release" }) }),
    );
    await page.getByRole("link", { name: "Issue #5" }).click();
    expect(navigate).toHaveBeenLastCalledWith({
      to: "/issues",
      search: { project: PROJECT, env: environmentId, issue: "github:5" },
    });
    await page.getByRole("link", { name: "PR #7" }).click();
    expect(navigate).toHaveBeenLastCalledWith({
      to: "/pull-requests",
      search: { project: PROJECT, env: environmentId, pr: 7 },
    });
    await expect
      .element(page.getByRole("link", { name: "PR #8" }))
      .toHaveAttribute("title", "https://github.com/other/app/pull/8");
  } finally {
    await screen.unmount();
  }
});

it("shows a task's existing chats and reviews, and distinguishes detaching from deleting", async () => {
  const column = board.columns.find((c) => c.cards.some((card) => card.id === "Release"))!;
  const item = column.cards.find((card) => card.id === "Release")!;
  const remove = vi.fn();
  const detach = vi.fn();
  const screen = await render(
    <AppAtomRegistryProvider>
      <KanbanEditor
        edit={{ kind: "card", item, column }}
        board={{ ...board, id: "secondary" }}
        checkout={checkout}
        close={() => {}}
        remove={remove}
        detach={detach}
        save={async () => true}
        error=""
      />
    </AppAtomRegistryProvider>,
  );
  try {
    await expect.element(page.getByRole("button", { name: "Release test" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Checks", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Remove from board" }).click();
    expect(detach).toHaveBeenCalledOnce();
    await page.getByRole("button", { name: "Delete task" }).click();
    expect(remove).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Confirm delete" }).click();
    expect(remove).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});

it("keeps links and navigation available when the node is read only", async () => {
  const column = board.columns.find((c) => c.cards.some((card) => card.id === "Release"))!;
  const item = column.cards.find((card) => card.id === "Release")!;
  const close = vi.fn();
  const save = vi.fn(async () => true);
  const screen = await render(
    <AppAtomRegistryProvider>
      <KanbanEditor
        readOnly
        edit={{ kind: "card", item, column }}
        board={board}
        checkout={checkout}
        close={close}
        remove={vi.fn()}
        save={save}
        error=""
      />
    </AppAtomRegistryProvider>,
  );
  try {
    await expect.element(page.getByRole("textbox", { name: "Title" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Delete task" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
    await page.getByRole("link", { name: "Issue #5" }).click();
    expect(navigate).toHaveBeenLastCalledWith({
      to: "/issues",
      search: { project: PROJECT, env: environmentId, issue: "github:5" },
    });
    await userEvent.keyboard("{Escape}");
    expect(close).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

it("waits for the node to acknowledge quick-add and keeps the failed draft", async () => {
  let resolve!: (acknowledged: boolean) => void;
  const response = new Promise<boolean>((done) => {
    resolve = done;
  });
  const update = vi.fn(() => response);
  const screen = await render(<KanbanColumns {...view} update={update} />);
  try {
    const quick = page.getByRole("textbox", { name: "Quick add to To do" });
    await quick.fill("Retry this");
    await userEvent.keyboard("{Enter}{Enter}");
    expect(update).toHaveBeenCalledOnce();
    resolve(false);
    await expect.element(quick).not.toHaveAttribute("readonly");
    await expect.element(quick).toHaveValue("Retry this");
  } finally {
    await screen.unmount();
  }
});
