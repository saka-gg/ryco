import "../../index.css";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

const navigate = vi.fn(async (_options: unknown) => undefined);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ state: { matches: [] }, navigate }),
}));

import { TaskBoardView } from "./TaskBoard";
import { buildTaskBoard, type BoardSource } from "./taskBoard.logic";
import { asSaved, source, start, task, withChat, PROJECT, THREAD } from "./taskBoard.testUtils";
import type { TasksSearch } from "./tasksSearch";

const navigateBoard = vi.fn();
function BoardWithRoute({ sources }: { readonly sources: readonly BoardSource[] }) {
  const [search, setSearch] = useState<TasksSearch>({ view: "board" });
  return (
    <TaskBoardView
      sources={sources}
      cards={buildTaskBoard(sources)}
      search={search}
      onSearchChange={(next) => {
        navigateBoard(next);
        setSearch(next);
      }}
    />
  );
}
function board(sources: readonly BoardSource[]) {
  return <BoardWithRoute sources={sources} />;
}

it("shows partial coverage, read-only details and scoped routes to a moved chat and its checks", async () => {
  await page.viewport(1_420, 820);
  const remote = withChat(source("Studio"), "Remote work", { approval: true, watch: true });
  const owner = withChat(
    source("Air", [
      task("release", {
        title: "Test release",
        notes: "Follow the staging issue",
        links: [
          { kind: "issue", number: 42, url: "https://github.com/acme/ryco/issues/42" },
          { kind: "thread", threadId: THREAD, environmentId: remote.machine.environmentId },
        ],
      }),
    ]),
    "Wrong chat",
  );
  const saved = asSaved(source("Offline", [task("Saved job")]));
  const screen = await render(board([owner, remote, saved]));
  await expect.element(page.getByText("2 of 3 connected")).toBeVisible();
  await expect.element(page.getByText("Partial results")).toBeVisible();
  await expect.element(page.getByText(/Saved copy ·/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Refresh Air" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Refresh Offline" }))
    .not.toBeInTheDocument();
  const needsYou = page.getByRole("region", { name: "Needs you" });
  await expect.element(needsYou.getByText(/Status from Studio/)).toBeVisible();
  await needsYou.getByText("Test release").click();
  expect(navigateBoard).toHaveBeenLastCalledWith({ view: "board", env: "Air", task: "release" });
  const detail = page.getByRole("dialog");
  await expect.element(detail.getByText("Follow the staging issue")).toBeVisible();
  await expect
    .element(detail.getByRole("link"))
    .toHaveAttribute("href", "https://github.com/acme/ryco/issues/42");
  await expect.element(detail.getByText("Wrong chat")).not.toBeInTheDocument();
  await expect.element(detail.getByText("/trees/feature")).toBeVisible();
  await expect.element(detail.getByText("3 checks failed")).toBeVisible();
  await expect.element(detail.getByText("Merge conflict")).toBeVisible();
  await expect.element(detail.getByRole("checkbox")).not.toBeInTheDocument();
  await detail.getByRole("button", { name: "Remote work" }).click();
  expect(navigate).toHaveBeenLastCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: remote.machine.environmentId, threadId: THREAD },
  });
  await detail.getByRole("button", { name: "Checks" }).click();
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      search: { env: remote.machine.environmentId, project: PROJECT, pr: 7, tab: "checks" },
    }),
  );
  await detail.getByRole("button", { name: /#7.*Update on Studio/ }).click();
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      search: { env: remote.machine.environmentId, project: PROJECT, pr: 7 },
    }),
  );
  // The target went away without the dialog closing. No private link title survives.
  await screen.rerender(board([owner, saved]));
  await expect.element(detail.getByRole("button", { name: "Remote work" })).not.toBeInTheDocument();
  await expect
    .element(detail.getByRole("button", { name: "Chat on another machine" }))
    .toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await expect.element(detail).not.toBeInTheDocument();
  expect(navigateBoard).toHaveBeenLastCalledWith({ view: "board" });
});

it("removes saved delegation details from an open card when sharing starts", async () => {
  const sources = [
    asSaved(
      source("Desk", [
        task("Report", {
          delegations: [
            { ...start("failed"), branch: "confidential-branch", error: "Private dispatch error" },
          ],
        }),
      ]),
    ),
  ];
  const show = (active: boolean) => (
    <TaskBoardView
      sources={sources}
      cards={buildTaskBoard(sources, { active, privateTagKeys: new Set(["private"]) })}
      search={{ view: "board", env: "Desk", task: "Report" }}
      onSearchChange={vi.fn()}
    />
  );
  const screen = await render(show(false));
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Private dispatch error")).toBeVisible();
  await expect.element(dialog.getByText(/confidential-branch/)).toBeVisible();
  await screen.rerender(show(true));
  await expect.element(dialog.getByText("Report", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Private dispatch error")).not.toBeInTheDocument();
  await expect.element(dialog.getByText(/confidential-branch/)).not.toBeInTheDocument();
  await screen.rerender(show(false));
  await expect.element(dialog.getByText("Private dispatch error")).toBeVisible();
});

it("resolves a card link only for the requested machine, even when another task has its ID", async () => {
  const local = source("Laptop", [
    task("shared", { title: "Local release", notes: "Wrong context" }),
  ]);
  const remote = source("Desktop", [
    task("shared", { title: "Remote release", notes: "Right context" }),
  ]);
  const show = (sources: readonly BoardSource[]) => (
    <TaskBoardView
      sources={sources}
      cards={buildTaskBoard(sources)}
      search={{ view: "board", env: "Desktop", task: "shared" }}
      onSearchChange={vi.fn()}
    />
  );
  const screen = await render(show([local]));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await screen.rerender(show([local, remote]));
  await expect.element(page.getByRole("dialog").getByText("Right context")).toBeVisible();
  await expect.element(page.getByRole("dialog").getByText("Wrong context")).not.toBeInTheDocument();
  await screen.rerender(show([local]));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("filters colliding project and task IDs, clears unavailable filters and supports review search", async () => {
  await page.viewport(1_420, 820);
  const first = source("Laptop", [
    task("same", { title: "Network retry", delegations: [start("running")] }),
  ]);
  const second = withChat(
    source("Desktop", [task("same", { title: "Release QA", links: [{ kind: "pr", number: 7 }] })]),
    "Desktop chat",
  );
  const screen = await render(board([first, second]));
  const running = page.getByRole("region", { name: "Running" });
  await expect.element(running.getByText("Network retry")).toBeVisible();
  const projects = page.getByRole("combobox", { name: "All projects" });
  await projects.selectOptions("Ryco · Desktop");
  await expect.element(page.getByText("Network retry")).not.toBeInTheDocument();
  await expect.element(page.getByText("Release QA")).toBeVisible();
  await page.getByRole("combobox", { name: "Any PR status" }).selectOptions("Merged PR");
  await page.getByRole("combobox", { name: "All statuses" }).selectOptions("Running");
  await expect.element(page.getByText("No tasks match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect.element(running.getByText("Network retry")).toBeVisible();
  await page.getByRole("searchbox").fill("#7");
  await expect.element(page.getByText("Network retry")).not.toBeInTheDocument();
  await expect.element(page.getByText("Release QA")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("combobox", { name: "All machines" }).selectOptions("Laptop");
  await expect.element(page.getByText("Release QA")).not.toBeInTheDocument();
  await screen.rerender(board([second]));
  await expect.element(page.getByText("Release QA")).toBeVisible();
});

it("bounds card rendering for 1,000 tasks while search reaches the entire snapshot", async () => {
  await page.viewport(1_420, 820);
  const tasks = Array.from({ length: 1_000 }, (_, id) => task("Job " + id));
  await render(board([source("Desktop", tasks)]));
  const cardCount = () => document.querySelectorAll("[data-board-card]").length;
  expect(cardCount()).toBe(24);
  await page.getByRole("button", { name: "Show more" }).click();
  expect(cardCount()).toBe(48);
  await page.getByRole("searchbox").fill("Job 732");
  await expect.element(page.getByText("Job 732", { exact: true })).toBeVisible();
  expect(cardCount()).toBe(1);
});
