import { task } from "./tasks/taskBoard.testUtils";
import * as Schema from "effect/Schema";
import { KanbanSaveInput, WS_METHODS, type MessageId } from "@ryco/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { useCommandPaletteStore } from "../commandPaletteStore";
import { formatShortcutLabel } from "../keybindings";
import {
  DEFAULT_VIEWPORT,
  LOCAL_ENVIRONMENT_ID,
  PROJECT_ID,
  createSnapshotForTargetUser,
  dispatchedCommandTypes,
  mountChatView,
  mountLifecycleThread,
  setupChatViewBrowserSuite,
  waitForElement,
  waitForServerConfigToApply,
  waitForURL,
} from "./ChatView.browser.helpers";

vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

/** Opens the command palette, once the last one has closed, with `query` typed. */
async function searchPalette(query: string) {
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="command-palette"]')).toBeNull(),
  );
  useCommandPaletteStore.getState().setOpen(true);
  await page.getByPlaceholder("Search commands, projects, and threads...").fill(query);
  return page.getByTestId("command-palette");
}

describe("ChatView command palette lifecycle actions (full app)", () => {
  setupChatViewBrowserSuite();

  it("settles the open thread from the palette, showing its shortcut", async () => {
    const mounted = await mountLifecycleThread();

    try {
      await waitForServerConfigToApply();
      const palette = await searchPalette("settle");
      const settle = palette.getByText("Settle current thread", { exact: true });
      await expect.element(settle).toBeInTheDocument();
      const shortcut = formatShortcutLabel({
        key: "d",
        modKey: true,
        altKey: true,
        shiftKey: true,
        metaKey: false,
        ctrlKey: false,
      });
      await expect.element(palette.getByText(shortcut, { exact: true })).toBeInTheDocument();

      await settle.click();
      await vi.waitFor(() => expect(dispatchedCommandTypes()).toContain("thread.settle"));
      expect(useCommandPaletteStore.getState().open).toBe(false);
    } finally {
      await mounted.cleanup();
    }
  });

  it("says why a running thread's actions cannot run and sends nothing", async () => {
    const mounted = await mountLifecycleThread({ running: true });

    try {
      await waitForServerConfigToApply();
      const palette = await searchPalette("current thread");
      await expect
        .element(palette.getByText("Nothing to mark unread yet.", { exact: true }))
        .toBeInTheDocument();
      // Settle, snooze and archive all wait for the turn.
      expect(
        palette.getByText("Wait for the running work to finish.", { exact: true }).all(),
      ).toHaveLength(3);

      await palette.getByText("Settle current thread", { exact: true }).click();
      expect(useCommandPaletteStore.getState().open).toBe(true);
      expect(dispatchedCommandTypes()).not.toContain("thread.settle");
    } finally {
      useCommandPaletteStore.getState().setOpen(false);
      await mounted.cleanup();
    }
  });

  it("snoozes the open thread until a time picked from its submenu", async () => {
    const mounted = await mountLifecycleThread();

    try {
      await waitForServerConfigToApply();
      const palette = await searchPalette("snooze");
      await palette.getByText("Snooze current thread…", { exact: true }).click();
      await expect.element(palette.getByText("Snooze until", { exact: true })).toBeInTheDocument();
      // Always offered: on a Sunday "Next week" is the same time as "Tomorrow morning" and the
      // submenu drops the duplicate.
      await palette.getByText("Tomorrow morning", { exact: true }).click();
      await vi.waitFor(() => expect(dispatchedCommandTypes()).toContain("thread.snooze"));
    } finally {
      await mounted.cleanup();
    }
  });

  it("marks the open thread unread and archives it from the palette", async () => {
    const mounted = await mountLifecycleThread();

    try {
      await waitForServerConfigToApply();
      await (
        await searchPalette("unread")
      )
        .getByText("Mark current thread unread", { exact: true })
        .click();
      await expect
        .element(page.getByText("Thread marked unread", { exact: true }))
        .toBeInTheDocument();

      await (
        await searchPalette("archive")
      )
        .getByText("Archive current thread", { exact: true })
        .click();
      await vi.waitFor(() => expect(dispatchedCommandTypes()).toContain("thread.archive"));
    } finally {
      await mounted.cleanup();
    }
  });

  async function mountKanbanWorkspace() {
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-kanban" as MessageId,
      targetText: "kanban navigation",
    });
    const projectId = snapshot.projects[0]!.id;
    const tasks = [task("existing-task", { projectId, title: "Existing task" })];
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot,
      configureFixture: (fixture) => {
        const environment = {
          ...fixture.serverConfig.environment,
          capabilities: {
            ...fixture.serverConfig.environment.capabilities,
            localTasks: true,
            kanban: true,
          },
        };
        fixture.serverConfig = { ...fixture.serverConfig, environment };
        fixture.welcome = { ...fixture.welcome, environment };
      },
      resolveRpc: (body) => {
        if (body._tag === WS_METHODS.serverListLocalTasks) return { tasks, nextCursor: null };
        if (body._tag === WS_METHODS.serverSaveKanban) {
          const input = Schema.decodeUnknownSync(KanbanSaveInput)(body);
          const changedTasks = input.create?.map((row) => task(row.taskId, row)) ?? [];
          tasks.push(...changedTasks);
          return { revision: 1, boards: input.boards, changedTasks };
        }
        if (body._tag === WS_METHODS.serverGetKanban) return { boards: [], revision: 0 };
        return undefined;
      },
    });
    return { mounted, tasks, projectId };
  }

  it("activates each compact sidebar destination and returns to a full sidebar for drafts", async () => {
    const { mounted } = await mountKanbanWorkspace();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const route = async (target: string) => {
      await waitForURL(mounted.router, (p) => p === target, "Open " + target);
      await expect.element(button("Show sidebar")).toBeVisible();
    };
    try {
      await page.getByTestId("sidebar-kanban-link").click();
      await route("/kanban");
      await button("Search everywhere").click();
      await expect.element(page.getByTestId("command-palette")).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByTestId("command-palette")).not.toBeInTheDocument();
      const automations = page.getByTestId("sidebar-automations-link");
      await expect.element(automations).toHaveAttribute("href", "/automations");
      await automations.click();
      await route("/automations");
      await expect.element(automations).toHaveAttribute("aria-current", "page");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      for (const dest of ["issues", "pull-requests", "projects"]) {
        await page.getByTestId("sidebar-" + dest + "-link").click();
        await route("/" + dest);
      }
      await page.getByRole("link", { name: "Open statistics" }).click();
      await route("/statistics");
      await button("Show sidebar").click();
      await expect.element(button("Hide sidebar")).toBeVisible();
      // Expansion belongs only to the current page.
      await button("Settings").click();
      await route("/settings");
      await page.getByRole("link", { name: "Go to threads" }).click();
      await expect.element(button("Hide sidebar")).toBeVisible();
      await page.getByTestId("sidebar-kanban-link").click();
      await route("/kanban");
      await page.getByTestId("sidebar-new-thread-button").click();
      await waitForURL(mounted.router, (p) => p.startsWith("/draft/"), "Open a draft");
      await expect.element(button("Hide sidebar")).toBeVisible();
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens the thread's project in Automations from the palette and returns with Back", async () => {
    const mounted = await mountLifecycleThread();
    try {
      await waitForServerConfigToApply();
      const thread = mounted.router.state.location.pathname;
      const palette = await searchPalette("automations");
      await palette.getByText("Open automations", { exact: true }).click();
      await waitForURL(mounted.router, (path) => path === "/automations", "Open Automations");
      await expect
        .element(page.getByRole("heading", { name: "Automations", exact: true }))
        .toBeVisible();
      expect(mounted.router.state.location.search).toMatchObject({
        env: LOCAL_ENVIRONMENT_ID,
        project: PROJECT_ID,
      });
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      await page.getByRole("button", { name: "Go back", exact: true }).click();
      await waitForURL(mounted.router, (path) => path === thread, "Return to the thread");
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps Kanban compact through hover and keyboard focus until an explicit toggle", async () => {
    const { mounted, tasks, projectId } = await mountKanbanWorkspace();
    try {
      const path = mounted.router.state.location.pathname;
      const preference = localStorage.getItem("chat_thread_sidebar_open");
      const link = page.getByTestId("sidebar-kanban-link");
      await expect.element(link).toHaveAttribute("href", "/kanban");
      expect(document.querySelector('[data-testid="sidebar-tasks-link"]')).toBeNull();
      await link.click();
      await waitForURL(mounted.router, (p) => p === "/kanban", "Kanban should open.");
      await expect.element(page.getByRole("region", { name: "Kanban columns" })).toBeVisible();
      await page.getByRole("region", { name: "Kanban columns" }).hover();
      const rail = await waitForElement(
        () =>
          document.querySelector<HTMLElement>(
            '[data-collapsible="rail"] [data-slot="sidebar-container"]',
          ),
        "Kanban should retain the navigation rail.",
      );
      await expect.poll(() => rail.getBoundingClientRect().width).toBeLessThan(60);
      await expect
        .element(page.getByRole("button", { name: "Show sidebar", exact: true }))
        .toBeVisible();
      await expect.element(page.getByText("Existing task", { exact: true })).toBeVisible();
      await page.getByRole("textbox", { name: "Quick add to To do" }).fill("Ship the release");
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByText("Ship the release", { exact: true })).toBeVisible();
      expect(tasks.map((item) => item.projectId)).toEqual([projectId, projectId]);
      await page.getByRole("button", { name: "List", exact: true }).click();
      await expect.element(page.getByRole("region", { name: "Kanban list" })).toBeVisible();
      await expect.element(page.getByText("Existing task", { exact: true })).toBeVisible();
      await expect.element(page.getByText("Ship the release", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Board", exact: true }).click();
      await expect.element(page.getByRole("region", { name: "Kanban columns" })).toBeVisible();
      expect(localStorage.getItem("chat_thread_sidebar_open")).toBe(preference);
      await expect.element(page.getByTestId("sidebar-projects-link")).toBeVisible();
      const pageLeft = () =>
        document.querySelector('[data-slot="kanban-page"]')!.getBoundingClientRect().left;
      const left = pageLeft();
      expect(left).toBeCloseTo(rail.getBoundingClientRect().right, 0);
      await link.hover();
      await vi.waitFor(() => {
        const popup = document.querySelector('[data-slot="tooltip-popup"]');
        expect(popup?.textContent).toContain("Kanban");
        expect(popup?.getBoundingClientRect().left).toBeGreaterThan(
          link.element().getBoundingClientRect().right,
        );
      });
      expect(rail.getBoundingClientRect().width).toBeLessThan(60);
      const target = link.element();
      if (target instanceof HTMLElement) target.focus();
      await userEvent.keyboard("{Tab}");
      await expect.element(page.getByTestId("sidebar-issues-link")).toHaveFocus();
      expect(rail.getBoundingClientRect().width).toBeLessThan(60);
      expect(pageLeft()).toBe(left);
      // Click the empty space below the destinations, above the footer.
      await page.getByTestId("sidebar-primary-actions").hover();
      await page.getByTestId("compact-sidebar").click({ position: { x: 22, y: 420 } });
      await expect.poll(() => rail.getBoundingClientRect().width).toBeGreaterThan(180);
      await page.getByRole("region", { name: "Kanban columns" }).hover();
      await page.getByRole("button", { name: "Hide sidebar", exact: true }).click();
      await expect.poll(() => rail.getBoundingClientRect().width).toBeLessThan(60);
      expect(localStorage.getItem("chat_thread_sidebar_open")).toBe(preference);
      await page.getByRole("button", { name: "Go back", exact: true }).click();
      await expect.element(page.getByRole("region", { name: "Kanban list" })).toBeVisible();
      await page.getByRole("button", { name: "Go forward", exact: true }).click();
      await expect.element(page.getByRole("region", { name: "Kanban columns" })).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Go forward", exact: true }))
        .toBeDisabled();
      await mounted.router.navigate({ to: "/projects", search: { view: "board" } });
      await waitForURL(
        mounted.router,
        (p) => p === "/kanban",
        "Legacy project boards should redirect.",
      );
      await mounted.router.navigate({ to: path });
      await expect.element(link).toBeVisible();
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the Tasks command when Kanban replaces the sidebar entry", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-command-palette-tasks" as MessageId,
        targetText: "command palette tasks",
      }),
      configureFixture: (nextFixture) => {
        const environment = {
          ...nextFixture.serverConfig.environment,
          capabilities: { ...nextFixture.serverConfig.environment.capabilities, localTasks: true },
        };
        nextFixture.serverConfig = { ...nextFixture.serverConfig, environment };
        nextFixture.welcome = { ...nextFixture.welcome, environment };
      },
      resolveRpc: (body) =>
        body._tag === WS_METHODS.serverListLocalTasks ? { tasks: [], nextCursor: null } : undefined,
    });

    try {
      await waitForServerConfigToApply();
      await waitForElement(
        () => document.querySelector('[data-testid="sidebar-kanban-link"]'),
        "The sidebar should offer Kanban.",
      );
      await (await searchPalette("tasks")).getByText("Open tasks", { exact: true }).click();
      await waitForURL(mounted.router, (path) => path === "/tasks", "Tasks should open.");
    } finally {
      await mounted.cleanup();
    }
  });

  it("offers no Tasks page on a node without tasks", async () => {
    const mounted = await mountLifecycleThread();

    try {
      await waitForServerConfigToApply();
      const palette = await searchPalette("tasks");
      await expect
        .element(palette.getByText("Show Inbox sidebar", { exact: true }))
        .toBeInTheDocument();
      expect(palette.element().textContent).not.toContain("Open tasks");
    } finally {
      useCommandPaletteStore.getState().setOpen(false);
      await mounted.cleanup();
    }
  });
});
