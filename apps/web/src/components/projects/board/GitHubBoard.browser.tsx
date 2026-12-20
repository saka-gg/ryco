import * as Schema from "effect/Schema";
import "../../../index.css";
import "../projects.css";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { calibratePointerInput, cdpSession } from "../../../../test/browserPointer";
import GitHubBoard from "./GitHubBoard";
import { appLocalStorage } from "~/hooks/useLocalStorage";
import { useState } from "react";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { SidebarProvider } from "../../ui/sidebar";
import type { KanbanSearch } from "~/kanbanRoute";
import { LocalTask, type KanbanLayout, type KanbanSaveInput } from "@ryco/contracts";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { source, task } from "../../tasks/taskBoard.testUtils";
import { buildTaskBoard } from "../../tasks/taskBoard.logic";
import { projectBoards, layoutOf } from "./taskLayouts";
import { KanbanPage } from "./KanbanPage";
import {
  LOCAL_ENV,
  RYCO_LOCAL,
  resetProjectsFixtureState,
  seedProjectsFixtureStore,
} from "../testing/projectFixtures";
import { boardFixture } from "./boardTestFixture";
import { readBoard, useBoardConnection } from "./boardConnection";

function TestPage() {
  const [search, setSearch] = useState<KanbanSearch>({ env: LOCAL_ENV, project: RYCO_LOCAL });
  return (
    <AppAtomRegistryProvider>
      <SidebarProvider open={false} onOpenChange={() => undefined}>
        <KanbanPage search={search} onSearchChange={setSearch} />
      </SidebarProvider>
    </AppAtomRegistryProvider>
  );
}

async function choose(name: string, option: string) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

async function openGitHub() {
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Import from GitHub" }).click();
}

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("./boardConnection", () => ({
  readBoard: vi.fn(),
  useBoardConnection: vi.fn(),
}));
type Fixture = {
  revision: number;
  layouts: readonly KanbanLayout[];
  tasks: Map<string, LocalTask>;
};
const nodes = new Map<string, Fixture>();
function fixture(project: string) {
  let state = nodes.get(project);
  if (!state) {
    state = { revision: 0, layouts: [], tasks: new Map() };
    nodes.set(project, state);
  }
  return state;
}
vi.mock("./useKanbanNode", () => ({
  useKanbanNode({ projectId, environmentId }: ProjectCheckoutOption) {
    const [, rerender] = useState(0);
    const db = fixture(projectId);
    const revision = db.revision;
    const owner = source(environmentId, [...db.tasks.values()]);
    const boards = projectBoards(db.layouts, buildTaskBoard([owner]));
    return {
      supported: true,
      ready: true,
      writable: true,
      saving: false,
      boards,
      layouts: boards.map(layoutOf),
      revision,
      async commit(change: KanbanSaveInput | LocalTask) {
        if ("taskId" in change) db.tasks.delete(change.taskId);
        else {
          if (change.expectedRevision !== db.revision)
            throw new Error("Boards changed on another device.");
          db.revision++;
          db.layouts = change.boards;
          for (const input of change.create ?? [])
            db.tasks.set(
              input.taskId,
              task(input.taskId, { ...input, status: input.state ?? "todo" }),
            );
          for (const patch of change.update ?? []) {
            const current = db.tasks.get(patch.taskId)!;
            db.tasks.set(
              patch.taskId,
              Schema.decodeUnknownSync(LocalTask)({
                ...current,
                ...patch,
                revision: current.revision + 1,
                status: patch.state ?? current.status,
              }),
            );
          }
        }
        rerender((n) => n + 1);
      },
    };
  },
}));
const url = "https://github.com/orgs/example/projects/3/views/2";
const key = `ryco:github-board:v1:${JSON.stringify(["local-fixture", LOCAL_ENV, RYCO_LOCAL])}`;

describe("Standalone Kanban", () => {
  beforeEach(() => {
    nodes.clear();
    seedProjectsFixtureStore();
    appLocalStorage.removeItem(key);
    appLocalStorage.removeItem(key.replace("github-board", "kanban"));
    appLocalStorage.removeItem(key.replace("github-board", "kanban") + ":active");
    vi.mocked(useBoardConnection).mockReturnValue({
      owner: "local-fixture",
      generation: "connected-once",
      unavailable: null,
    });
    vi.mocked(readBoard).mockReset().mockResolvedValue(boardFixture());
  });
  afterEach(() => {
    resetProjectsFixtureState();
    appLocalStorage.removeItem(key);
    appLocalStorage.removeItem(key.replace("github-board", "kanban"));
    appLocalStorage.removeItem(key.replace("github-board", "kanban") + ":active");
  });

  it("imports a device board only on request and keeps its original intact", async () => {
    const storageKey = key.replace("github-board", "kanban");
    const original = JSON.stringify([
      {
        id: "local-view",
        title: "Earlier board",
        columns: [
          {
            id: "archived",
            title: "Done",
            cards: [
              {
                id: "earlier-task",
                title: "Document the release",
                notes: "Device notes",
                priority: "High",
                due: "",
                tags: ["Docs"],
              },
            ],
          },
        ],
      },
    ]);
    appLocalStorage.setItem(storageKey, original);
    const screen = await render(<TestPage />);
    try {
      expect(fixture(RYCO_LOCAL).tasks.size).toBe(0);
      await page.getByRole("button", { name: "Import", exact: true }).click();
      await page.getByRole("menuitem", { name: "Import device boards" }).click();
      await expect.element(page.getByText("Earlier board")).toBeVisible();
      expect(fixture(RYCO_LOCAL).tasks.size).toBe(0);
      await page.getByRole("button", { name: "Import board" }).click();
      await expect.element(page.getByText("Document the release")).toBeVisible();
      expect(fixture(RYCO_LOCAL).tasks.get("earlier-task")).toMatchObject({
        state: "done",
        notes: "Device notes",
        priority: "high",
        kanban: { tags: ["Docs"] },
      });
      expect(appLocalStorage.getItem(storageKey)).toBe(original);
      await page.getByRole("button", { name: "Import", exact: true }).click();
      await page.getByRole("menuitem", { name: "Import device boards" }).click();
      await expect.element(page.getByRole("button", { name: "Imported" })).toBeDisabled();
    } finally {
      await screen.unmount();
    }
  });

  it("adds successive cards inline and moves them by keyboard or pointer", async () => {
    await page.viewport(1150, 800);
    const screen = await render(<TestPage />);
    const todo = page.getByRole("region", { name: "To do" });
    const progress = page.getByRole("region", { name: "In progress" });
    const input = todo.getByRole("textbox", { name: "Quick add to To do" });
    const card = (name: string) => page.getByRole("button", { name, exact: true });
    try {
      for (const title of ["Plan release", "Publish notes"]) {
        await input.fill(title);
        await userEvent.keyboard("{Enter}");
        await expect.element(card(title)).toBeVisible();
        await expect.element(input).toHaveFocus();
        await expect.element(input).toHaveValue("");
      }
      await input.fill("Cancelled");
      await userEvent.keyboard("{Escape}");
      await expect.element(input).toHaveValue("");
      const second = card("Publish notes").element();
      if (!(second instanceof HTMLElement)) throw new Error("Missing card");
      second.focus();
      await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
      await expect
        .poll(() => todo.element().querySelector("[data-card] button")?.textContent)
        .toBe("Publish notes");
      await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
      await expect.element(progress.getByText("Publish notes")).toHaveFocus();
      const position = await calibratePointerInput();
      const source = card("Plan release").element().getBoundingClientRect();
      const target = card("Publish notes").element().getBoundingClientRect();
      const mouse = (type: string, x: number, y: number) =>
        cdpSession().send("Input.dispatchMouseEvent", {
          type,
          ...position(x, y),
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
        });
      const x = target.left + 10;
      const y = target.top + 4;
      await mouse("mousePressed", source.left + 10, source.top + 10);
      try {
        await mouse("mouseMoved", source.left + 30, source.top + 10);
        await mouse("mouseMoved", x, y);
        await expect
          .poll(() => progress.element().querySelector("[data-card] [data-slot=insert-line]"))
          .toBeTruthy();
      } finally {
        await mouse("mouseReleased", x, y);
      }
      await expect
        .poll(() => progress.element().querySelector("[data-card] button")?.textContent)
        .toBe("Plan release");
      await expect.element(todo.getByText("Plan release")).not.toBeInTheDocument();
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      // An out-of-date tab must keep the draft and leave the newer board intact.
      fixture(RYCO_LOCAL).revision++;
      await input.fill("Keep this draft");
      await userEvent.keyboard("{Enter}");
      await expect.element(input).toHaveValue("Keep this draft");
      await expect.element(page.getByRole("alert")).toBeVisible();
      expect(page.getByRole("alert").element().textContent).toContain("Boards changed");
      expect(fixture(RYCO_LOCAL).tasks.size).toBe(2);
    } finally {
      await screen.unmount();
    }
  });

  it("searches by checkout path and dismisses a search without changing projects", async () => {
    const screen = await render(<TestPage />);
    try {
      const picker = page.getByRole("combobox", { name: "Project", exact: true });
      await picker.click();
      const search = page.getByRole("combobox", { name: "Search projects" });
      await search.fill("missing checkout");
      await expect.element(page.getByText("No matching projects")).toBeVisible();
      await search.fill("/home/me/src/");
      await expect.element(page.getByRole("option", { name: /Studio/ })).toBeVisible();
      await expect.element(page.getByRole("option", { name: /Users\/me/ })).not.toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      await expect.element(search).not.toBeInTheDocument();
      await expect
        .element(picker.getByText("ryco"))
        .toHaveAttribute("title", "/Users/me/Code/ryco");
    } finally {
      await screen.unmount();
    }
  });

  it("edits tasks across layouts, persists them on the selected node and imports only on request", async () => {
    await page.viewport(1150, 800);
    const screen = await render(<TestPage />);
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const title = (value: string) => page.getByRole("textbox", { name: "Title" }).fill(value);
    try {
      await click("New board");
      await title("Roadmap");
      await click("Create");
      await page.getByRole("button", { name: "Add card" }).first().click();
      await title("Release");
      await page.getByLabelText("Tags", { exact: true }).fill("Frontend");
      await page.getByLabelText("Assignees", { exact: true }).fill("Sam");
      const priority = page.getByLabelText("Priority", { exact: true });
      await priority.click();
      await page.getByRole("option", { name: "High", exact: true }).click();
      await page
        .getByLabelText("Links", { exact: true })
        .fill("https://github.com/example/sample/pull/42");
      await click("Create");
      expect([...fixture(RYCO_LOCAL).tasks.values()][0]).toMatchObject({
        priority: "high",
        assignee: "Sam",
        kanban: { tags: ["Frontend"] },
      });
      await click("Release");
      await click("Remove Frontend");
      await page.getByLabelText("Tags", { exact: true }).click();
      await page.getByRole("option", { name: "Frontend", exact: true }).click();
      await expect.element(page.getByRole("button", { name: "Remove Frontend" })).toBeVisible();
      await priority.fill("Critical");
      await title("Release v2");
      await userEvent.keyboard("{Control>}{Enter}{/Control}");
      await expect.element(page.getByText("Release v2")).toBeVisible();
      expect([...fixture(RYCO_LOCAL).tasks.values()][0]).toMatchObject({
        priority: "urgent",
        kanban: { priorityLabel: "Critical" },
      });
      await expect
        .element(page.getByRole("region", { name: "Kanban columns" }).getByText("Frontend"))
        .toBeVisible();
      await expect
        .element(page.getByRole("link", { name: "PR #42" }))
        .toHaveAttribute("href", "https://github.com/example/sample/pull/42");
      await choose("Filter cards", "Unassigned");
      await expect.element(page.getByText("Release v2")).not.toBeInTheDocument();
      await click("Clear filters");
      await click("Add column");
      await title("Testing");
      await page.getByRole("radio", { name: "rose" }).click();
      await click("Create");
      await click("Release v2");
      await choose("Column", "Testing");
      await click("Save");
      await expect
        .element(page.getByRole("region", { name: "Testing" }).getByText("Release v2"))
        .toBeVisible();
      const picker = page.getByRole("combobox", { name: "Project", exact: true });
      await picker.click();
      const search = page.getByRole("combobox", { name: "Search projects" });
      await expect.element(search).toBeVisible();
      await search.fill("studio");
      await expect.element(page.getByRole("option", { name: /home\/me\/src\/ryco/ })).toBeVisible();
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByText("Release v2")).not.toBeInTheDocument();
      await expect.element(picker.getByText("Studio")).toBeVisible();
      await picker.click();
      await expect.element(search).toHaveValue("");
      await page.getByRole("option", { name: /Users\/me\/Code\/ryco$/ }).click();
      await expect.element(page.getByText("Release v2")).toBeVisible();
      expect(readBoard).not.toHaveBeenCalled();
      await openGitHub();
      await page.getByRole("textbox", { name: "GitHub project view URL" }).fill(url);
      await click("Open board");
      await click("Copy 42 cards");
      await expect
        .element(page.getByText("Improve release notes (1)", { exact: true }))
        .toBeVisible();
      // Card 42 in the fixture is the PR that Release v2 already links to.
      await expect.element(page.getByText("Release v2")).toBeVisible();
      await expect.element(page.getByText("Frontend", { exact: true }).first()).toBeInTheDocument();
      await click("Edit board");
      await click("Delete");
      await click("Confirm delete");
      await choose("Board", "Roadmap");
      await expect.element(page.getByText("Release v2")).toBeVisible();
      expect(appLocalStorage.getItem(key.replace("github-board", "kanban"))).toBeNull();
      expect(fixture(RYCO_LOCAL).tasks.size).toBe(42);
      await choose("Board", "All tasks");
      await click("List");
      await expect
        .element(page.getByRole("region", { name: "Kanban list" }).getByText("Release v2"))
        .toBeVisible();
      await click("Release v2");
      await title("New name");
      await click("Save");
      await choose("Board", "Roadmap");
      await click("Board");
      await expect.element(page.getByText("New name")).toBeVisible();
      await page.getByRole("combobox", { name: "Add existing task" }).click();
      await page.getByRole("combobox", { name: "Find a task" }).fill("release notes (1)");
      await userEvent.keyboard("{Enter}");
      await expect
        .element(
          page
            .getByRole("region", { name: "Kanban columns" })
            .getByText("Improve release notes (1)", { exact: true }),
        )
        .toBeVisible();
      expect(fixture(RYCO_LOCAL).tasks.size).toBe(42);
    } finally {
      await screen.unmount();
    }
  });

  it("imports a device board only on request and keeps the original", async () => {
    const saved = JSON.stringify([
      {
        id: "first",
        title: "Old board",
        columns: [
          {
            id: "old-todo",
            title: "To do",
            cards: [
              { id: "old-task", title: "Migrate this", notes: "Notes", due: "", priority: "Low" },
            ],
          },
        ],
      },
    ]);
    const oldKey = key.replace("github-board", "kanban");
    appLocalStorage.setItem(oldKey, saved);
    const screen = await render(<TestPage />);
    try {
      expect(fixture(RYCO_LOCAL).tasks.size).toBe(0);
      await page.getByRole("button", { name: "Import", exact: true }).click();
      await page.getByRole("menuitem", { name: "Import device boards" }).click();
      await page.getByRole("button", { name: "Import board" }).click();
      await expect.element(page.getByText("Migrate this")).toBeVisible();
      expect(fixture(RYCO_LOCAL).tasks.get("old-task")?.notes).toBe("Notes");
      expect(appLocalStorage.getItem(oldKey)).toBe(saved);
    } finally {
      await screen.unmount();
    }
  });

  it("opens the GitHub preview and filters issue and PR cards", async () => {
    await page.viewport(1000, 780);
    const screen = await render(<TestPage />);
    try {
      await expect.element(screen.getByRole("heading", { name: "Kanban" })).toBeVisible();
      await openGitHub();
      await screen.getByRole("textbox", { name: "GitHub project view URL" }).fill(url);
      await screen.getByRole("button", { name: "Open board" }).click();
      await expect.element(screen.getByText("42 of 42 cards")).toBeVisible();
      expect(readBoard).toHaveBeenLastCalledWith(LOCAL_ENV, { viewUrl: url });
      await expect
        .element(screen.getByRole("link", { name: "Linked PR #88" }))
        .toHaveAttribute("href", "https://github.com/example/sample/pull/88");
      await expect.element(screen.getByText("2026-03-31")).toBeVisible();
      expect(screen.container.querySelector('[aria-label="Done"] ul')?.children.length).toBe(0);
      await choose("Priority", "Next");
      await expect.element(screen.getByText("14 of 42 cards")).toBeVisible();
      await choose("Priority", "No priority");
      await expect.element(screen.getByText("14 of 42 cards")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Improve release notes (1)");
      expect(appLocalStorage.getItem(key)).toContain("github.com");
      expect(appLocalStorage.getItem(key)).not.toContain("Workspace planning");
      await screen.getByRole("button", { name: "Back to Kanban" }).click();
      await openGitHub();
      await expect.element(screen.getByText("42 of 42 cards")).toBeVisible();
      expect(vi.mocked(readBoard)).toHaveBeenCalledTimes(2);
      await choose("Sort", "Priority order");
      expect(screen.container.querySelector('[aria-label="In review"] li a')?.textContent).toBe(
        "Measure cache hit rate (2)",
      );
      await choose("Priority", "No priority");
      await screen.getByRole("button", { name: "Refresh" }).click();
      await expect.poll(() => vi.mocked(readBoard).mock.calls.length).toBe(3);
      await expect.element(screen.getByText("14 of 42 cards")).toBeVisible();
      await expect
        .element(screen.getByRole("combobox", { name: "Sort", exact: true }))
        .toHaveTextContent("Priority order");
      await screen.getByText("Map custom fields").click();
      await choose("Priority field", "Impact");
      await expect
        .poll(() => vi.mocked(readBoard).mock.lastCall)
        .toEqual([LOCAL_ENV, { viewUrl: url, priorityField: "Impact" }]);
    } finally {
      await screen.unmount();
    }
  });

  it("hides private rows during refresh, rejects stale responses and clears denied reads", async () => {
    await page.viewport(820, 740);
    await cdpSession().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    appLocalStorage.setItem(key, JSON.stringify({ url, priority: "", date: "" }));
    const screen = await render(<TestPage />);
    try {
      await openGitHub();
      await expect.element(screen.getByText("42 of 42 cards")).toBeVisible();
      expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
      const shell = screen.container.querySelector('[data-slot="kanban-page"]');
      if (!shell) throw new Error("Missing board shell");
      expect(getComputedStyle(shell).animationName).toBe("none");
      const bounds = screen.container.getBoundingClientRect();
      expect(
        screen.getByRole("region", { name: "Status columns" }).element().getBoundingClientRect()
          .right,
      ).toBeLessThanOrEqual(bounds.right + 1);
      let finishOld: (result: ReturnType<typeof boardFixture>) => void = () => {};
      const old = new Promise<ReturnType<typeof boardFixture>>((resolve) => {
        finishOld = resolve;
      });
      vi.mocked(readBoard)
        .mockImplementationOnce(() => old)
        .mockRejectedValueOnce(new Error("Project access denied."));
      await screen.getByRole("button", { name: "Refresh" }).click();
      await expect.element(screen.getByText("Reading the saved view from GitHub…")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Improve release notes (1)");
      await screen.getByRole("button", { name: "Refresh" }).click();
      await expect.element(screen.getByText("Project access denied.")).toBeVisible();
      finishOld(boardFixture());
      await old;
      await vi.waitFor(() => expect(screen.container.textContent).toContain("Board unavailable"));
      expect(screen.container.textContent).not.toContain("Improve release notes (1)");
    } finally {
      await cdpSession().send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "" }],
      });
      await screen.unmount();
    }
  });

  it("discards private cards on account change and on loss of owner access", async () => {
    appLocalStorage.setItem(key, JSON.stringify({ url, priority: "", date: "" }));
    const board = () => <GitHubBoard environmentId={LOCAL_ENV} projectId={RYCO_LOCAL} />;
    const screen = await render(board());
    try {
      await expect.element(screen.getByText("42 of 42 cards")).toBeVisible();
      vi.mocked(useBoardConnection).mockReturnValue({
        owner: "second",
        generation: "another",
        unavailable: null,
      });
      await screen.rerender(board());
      await expect.element(screen.getByText("Connect a GitHub board")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Workspace planning");
      expect(readBoard).toHaveBeenCalledTimes(1);
      vi.mocked(useBoardConnection).mockReturnValue({
        owner: "local-fixture",
        generation: "new",
        unavailable: "Access revoked.",
      });
      await screen.rerender(board());
      await expect.element(screen.getByText("Access revoked.")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Workspace planning");
      expect(readBoard).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
    }
  });
});
