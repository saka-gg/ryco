import "../../index.css";

import type { ThreadGoal } from "@ryco/contracts";
import type { BackgroundTask, BackgroundWork } from "@ryco/shared/backgroundWork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import { deriveAgentPanelModel } from "../../threadWorkspaceViewModel";
import { makeRuntimeAgent } from "../agents/agentRosterTestFixtures";
import type { ThreadLiveWork } from "../delegation/threadLiveWork";
import { makeThreadLiveWork } from "../delegation/threadLiveWorkTestFixtures";
import { TestDeck } from "./composerDeckTestFixtures";
import { deckChip } from "./deckTestQueries";

// What the chat itself has going on beside its turn: agents, background tasks and its goal.

const twoAgents = deriveAgentPanelModel({
  agents: [
    makeRuntimeAgent("a", { title: "visual:reading-pos", progress: "Using Read" }),
    makeRuntimeAgent("b", { title: "impl:paste-recall", status: "completed" }),
  ],
});

const task = (id: string, overrides: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id,
  title: id,
  runtimeSessionId: "epoch",
  status: "running",
  startedAt: "2026-09-15T00:00:00Z",
  updatedAt: "2026-09-15T00:00:10Z",
  attempt: 0,
  canStop: true,
  elapsedMs: 0,
  activeSince: null,
  ...overrides,
});

const only = (...tasks: BackgroundTask[]): BackgroundWork => ({ tasks, detailsOmitted: false });

let mounted: Awaited<ReturnType<typeof render>> | undefined;
beforeEach(async () => {
  await page.viewport(1_000, 700);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const view = (work: BackgroundWork, overrides: Partial<ThreadLiveWork> = {}) => (
  <div style={{ width: "100%", maxWidth: 620, padding: 20 }}>
    <TestDeck liveWork={makeThreadLiveWork({ work, ...overrides })} />
  </div>
);
const stopButton = (title: string) => page.getByRole("button", { name: `Stop ${title}` });
const openTasks = () => page.getByRole("button", { name: /in background/ }).click();

describe("background tasks on the deck", () => {
  it("are one chip until opened, and a stop that was accepted is not yet a task that ended", async () => {
    const onStopTask = vi.fn(async () => {});
    const tasks = [task("Run tests"), task("Watch CI", { canStop: false })];
    const overrides = { onStopTask, agentPanelModel: twoAgents };
    mounted = await render(view(only(...tasks), overrides));
    expect(deckChip("agents")!.textContent).toContain("1 agent");
    expect(deckChip("tasks")!.textContent).toContain("2 in background");
    expect(document.querySelector("[data-background-task]")).toBeNull();

    await openTasks();
    await expect.element(stopButton("Watch CI")).toBeDisabled();
    await stopButton("Run tests").click();
    expect(onStopTask).toHaveBeenCalledExactlyOnceWith(tasks[0]);
    await expect.element(page.getByText("Stopping…")).toBeVisible();
    await expect.element(stopButton("Run tests")).toBeDisabled();

    // Closed and opened again, it is still on its way.
    await openTasks();
    await expect.poll(() => document.querySelector("[data-background-task]")).toBeNull();
    await openTasks();
    await expect.element(page.getByText("Stopping…")).toBeVisible();

    await mounted.rerender(view(only(tasks[1]!), overrides));
    await expect.element(stopButton("Run tests")).not.toBeInTheDocument();
    await expect.element(page.getByText("Run tests ended")).toBeVisible();
  });

  it("show why one did not stop, and let it be tried again", async () => {
    const onStopTask = vi.fn(async () => {
      throw new Error("Provider stop timed out");
    });
    mounted = await render(view(only(task("Run tests")), { onStopTask }));
    await openTasks();
    await stopButton("Run tests").click();
    await expect.element(page.getByRole("alert")).toMatchTextContent("Provider stop timed out");
    await expect.element(stopButton("Run tests")).toBeEnabled();
  });

  it("stay listed while the connection is gone, and stop only once it can carry that", async () => {
    const work = only(task("Watch CI", { status: "idle", elapsedMs: 10_000 }));
    mounted = await render(view(work, { connected: false }));
    await openTasks();
    await expect
      .element(page.getByText("Connection lost · task status is unconfirmed"))
      .toBeVisible();
    await expect.element(page.getByText("Status unconfirmed")).toBeVisible();
    await expect.element(stopButton("Watch CI")).toBeDisabled();
    await mounted.rerender(view(work, { mutationReady: false }));
    await expect.element(page.getByText("Paused / idle")).toBeVisible();
    await expect.element(stopButton("Watch CI")).toBeDisabled();
    await mounted.rerender(view(work));
    await expect.element(stopButton("Watch CI")).toBeEnabled();
  });

  it("scroll within their panel however many there are, and say when some are not told", async () => {
    const tasks = Array.from({ length: 100 }, (_, index) =>
      task(`Check ${index}`, { title: `Check ${index}: ${"long command ".repeat(12)}` }),
    );
    mounted = await render(view({ tasks, detailsOmitted: true }));
    await page.getByRole("button", { name: /^100 in background/ }).click();
    const panel = page.getByTestId("composer-deck-panel-tasks").element();
    expect(panel.clientHeight).toBeLessThanOrEqual(300);
    expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight);
    expect(document.querySelectorAll("[data-background-task]")).toHaveLength(100);
    await expect.element(page.getByText(/Additional details are unavailable/)).toBeInTheDocument();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  });

  it("can be stopped again when nothing was heard, and a late refusal of the first is ignored", async () => {
    let rejectFirst: ((error: Error) => void) | undefined;
    const onStopTask = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectFirst ??= reject;
        }),
    );
    mounted = await render(view(only(task("Run tests")), { onStopTask }));
    await openTasks();
    vi.useFakeTimers();
    (stopButton("Run tests").element() as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(20_001);
    vi.useRealTimers();
    await expect.element(page.getByRole("alert")).toMatchTextContent("Stop has not been confirmed");
    await expect.element(stopButton("Run tests")).toBeEnabled();
    await stopButton("Run tests").click();
    rejectFirst?.(new Error("Late failure"));
    await expect.element(page.getByText("Stopping…")).toBeVisible();
    await expect.element(stopButton("Run tests")).toBeDisabled();
  });

  it("are asked to stop once, as the activation on screen", async () => {
    const onStopTask = vi.fn(async () => {});
    const displayed = task("Reused task", { runtimeSessionId: "displayed-runtime", attempt: 4 });
    mounted = await render(view(only(displayed), { onStopTask }));
    await openTasks();
    const button = stopButton("Reused task").element() as HTMLButtonElement;
    button.click();
    button.click();
    expect(onStopTask).toHaveBeenCalledExactlyOnceWith(displayed);
  });

  it("have a chip of their own when all that is known is that something runs", async () => {
    mounted = await render(view(only(), { liveness: null }));
    expect(document.querySelector(".deck-chip")).toBeNull();

    const onStopAll = vi.fn();
    await mounted.rerender(view(only(), { liveness: "working", onStopAll }));
    await page.getByRole("button", { name: "Background work running" }).click();
    await page.getByRole("button", { name: "Stop all" }).click();
    expect(onStopAll).toHaveBeenCalledOnce();

    // A working turn's own agents show, but stop with the composer's Stop.
    await mounted.rerender(view(only(), { liveness: null, agentPanelModel: twoAgents }));
    await page.getByRole("button", { name: /^1 agent/ }).click();
    await expect.element(page.getByRole("list", { name: "Agents" })).toBeVisible();
    expect(page.getByRole("button", { name: "Stop all" }).elements()).toHaveLength(0);
  });
});

describe("the goal on the deck", () => {
  const goal: ThreadGoal = {
    objective: "Finish the migration",
    status: "active",
    tokenBudget: 1000,
    tokensUsed: 250,
    timeUsedSeconds: 60,
    createdAt: "2026-08-17T10:00:00.000Z",
    updatedAt: "2026-08-17T10:00:00.000Z",
  };
  const actions = () => ({
    onEdit: vi.fn(),
    onStatusChange: vi.fn(),
    onClear: vi.fn(),
    onRetry: vi.fn(),
    onBudgetChange: vi.fn(async () => true),
  });
  const mountGoal = async (
    patch: Partial<ThreadGoal>,
    handlers = actions(),
    options: { readonly isRunning?: boolean } = {},
  ) => {
    mounted = await render(
      <TestDeck
        model={{
          goal: { goal: { ...goal, ...patch }, isRunning: options.isRunning === true, ...handlers },
        }}
      />,
    );
    await page.getByRole("button", { name: /Finish the migration/ }).click();
    return handlers;
  };

  it("cannot be changed while the provider has not confirmed the last change", async () => {
    await mountGoal({
      synchronization: { requestId: "pending", state: "pending", action: "clear" },
    });
    await expect.element(page.getByText("Waiting for provider confirmation.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Clear goal" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Pause goal" })).toBeDisabled();
  });

  it("shows a change that failed, with a way to try it again", async () => {
    const handlers = await mountGoal({
      synchronization: {
        requestId: "failed",
        state: "failed",
        action: "clear",
        error: "Provider disconnected",
      },
    });
    await expect.element(page.getByRole("alert")).toMatchTextContent("Provider disconnected");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    expect(handlers.onRetry).toHaveBeenCalledOnce();
  });

  it("takes, changes and removes a token budget without resuming the goal", async () => {
    const handlers = await mountGoal({ status: "budgetLimited" });
    const input = page.getByRole("textbox", { name: "Goal token budget" });
    await input.fill("-1");
    await page.getByRole("button", { name: "Save budget" }).click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(handlers.onBudgetChange).not.toHaveBeenCalled();
    await input.fill("2000");
    await page.getByRole("button", { name: "Save budget" }).click();
    expect(handlers.onBudgetChange).toHaveBeenLastCalledWith(2000);
    await input.fill("");
    await page.getByRole("button", { name: "Save budget" }).click();
    expect(handlers.onBudgetChange).toHaveBeenLastCalledWith(null);
    expect(handlers.onStatusChange).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Resume goal" }).click();
    expect(handlers.onStatusChange).toHaveBeenCalledWith("active");
  });

  it("stops its clock while the page is hidden, and catches up when it is shown", async () => {
    let visibilityState: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    try {
      await mountGoal({}, actions(), { isRunning: true });
      const clock = () =>
        page
          .getByTestId("composer-deck-panel-goal")
          .element()
          .textContent!.match(/1m \d+s/)?.[0];
      expect(clock()).toBe("1m 0s");
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      const frozen = clock();
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      expect(clock()).toBe(frozen);
      visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      expect(clock()).not.toBe(frozen);
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
  });

  it.each(["active", "paused"] as const)(
    "tells no time and no budget for a %s reminder the provider does not track",
    async (status) => {
      await mountGoal({
        status,
        synchronization: { requestId: "fallback", state: "unsupported", action: "set" },
      });
      const panel = page.getByTestId("composer-deck-panel-goal");
      await expect
        .element(panel)
        .toMatchTextContent(status === "active" ? "Goal reminder" : "Goal paused");
      expect(panel.element().textContent).not.toMatch(/\d+m \d+s|tokens/);
      expect(page.getByRole("button", { name: "Budget" }).elements()).toHaveLength(0);
    },
  );
});
