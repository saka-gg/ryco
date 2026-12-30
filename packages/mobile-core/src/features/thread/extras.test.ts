import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { STOP_UNCONFIRMED_MS } from "@ryco/client-runtime/state/session/subagentStop";
import { RuntimeSessionId } from "@ryco/contracts/base-schemas";
import { HTML_RENDER_MAX_HEIGHT } from "@ryco/shared/htmlRender";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  activity,
  at,
  HERE,
  message,
  session,
  startThreadHost,
  THREAD,
  turn,
} from "../../../test/support/threadHost.ts";

import type { WireAgent, WirePageAsk } from "./contract.ts";

type Host = ReturnType<typeof startThreadHost>;
let host: Host;

beforeEach(() => {
  host = startThreadHost();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
  vi.restoreAllMocks();
});

const said = (id: string, role: string, text: string, second: number) =>
  message(id, role, text, { createdAt: at(second), updatedAt: at(second) });

describe("find in chat", () => {
  beforeEach(() => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        said("a", "user", "Where is the Cache?", 1),
        said("b", "assistant", "In the cache folder.", 2),
        said("c", "assistant", "Nothing here.", 3),
        said("d", "user", "Clear the cache", 4),
      ],
    });
  });

  it("starts at the newest match and steps around", async () => {
    const find = host.open("find");
    expect(find.read().state).toEqual({
      statusLabel: "",
      canStep: false,
      messageId: null,
      occurrence: 0,
      isShown: true,
      step: 0,
      pattern: null,
    });
    // One character is only looked for in what is loaded.
    await host.run("find", { query: "c" });
    await host.run("find", { query: "cache?" });
    expect(find.read().state).toMatchObject({ messageId: "a", pattern: "cache\\?" });
    await host.run("find", { query: "cache" });
    // It stays where it is while that still matches.
    expect(find.read().state).toMatchObject({ statusLabel: "1 of 3", messageId: "a" });
    await host.run("findStep", { direction: "older" });
    expect(find.read().state).toMatchObject({ statusLabel: "3 of 3", messageId: "d" });
    await host.run("findStep", { direction: "older" });
    expect(find.read().state).toMatchObject({ statusLabel: "2 of 3", messageId: "b" });
    find.close();
  });

  it("steps through every match of a message", async () => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        said("a", "user", "cache", 1),
        said("b", "assistant", "The cache, the CACHE and the cache.", 2),
      ],
    });
    const find = host.open("find");
    await host.run("find", { query: "cache" });
    expect(find.read().state).toMatchObject({
      statusLabel: "4 of 4",
      messageId: "b",
      occurrence: 2,
    });
    await host.run("findStep", { direction: "older" });
    expect(find.read().state).toMatchObject({ statusLabel: "3 of 4", occurrence: 1 });
    // The match stays the one it was while the word grows.
    await host.run("find", { query: "the cache" });
    expect(find.read().state).toMatchObject({ statusLabel: "2 of 3", occurrence: 1 });
    await host.run("findStep", { direction: "newer" });
    await host.run("findStep", { direction: "newer" });
    expect(find.read().state).toMatchObject({ statusLabel: "1 of 3", occurrence: 0 });
    find.close();
  });

  it("reads a very long message whole to show the match in it", async () => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        message("long", "assistant", "Its start", {
          createdAt: at(1),
          updatedAt: at(1),
          textPreview: { fullLength: 40_000 },
        }),
      ],
    });
    host.machine.orchestration.searchThreadMessages.mockResolvedValue([
      { threadId: THREAD, messageId: "long", snippet: "", timestamp: at(1) },
    ]);
    host.machine.orchestration.getMessageText.mockResolvedValue({
      text: "Its start, a needle and a second needle",
      truncated: false,
    });
    const find = host.open("find");
    await host.run("find", { query: "needle" });
    await vi.waitFor(() => expect(find.read().state).toMatchObject({ statusLabel: "2 of 2" }));
    expect(host.machine.orchestration.getMessageText).toHaveBeenCalledOnce();
    find.close();
  });

  it("adds what the machine finds in messages that are not loaded", async () => {
    host.machine.orchestration.searchThreadMessages.mockResolvedValue([
      { threadId: THREAD, messageId: "old", snippet: "", timestamp: at(0) },
      { threadId: THREAD, messageId: "b", snippet: "", timestamp: at(2) },
      { threadId: "another", messageId: "x", snippet: "", timestamp: at(2) },
    ]);
    const find = host.open("find");
    await host.run("find", { query: "folder" });
    expect(find.read().state).toMatchObject({ statusLabel: "1 of 1", messageId: "b" });
    await vi.waitFor(() =>
      expect(find.read().state).toMatchObject({ statusLabel: "2 of 2 or more", messageId: "b" }),
    );
    expect(host.machine.orchestration.searchThreadMessages).toHaveBeenCalledOnce();
    find.close();
  });

  it("counts what the row shows", async () => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        said("a", "user", "Look at the cache [the cache folder](https://cache.example/cache)", 1),
        said(
          "b",
          "assistant",
          "See [the cache](https://cache.example/(cache)/x), `[cache](cache)`",
          2,
        ),
        said(
          "c",
          "assistant",
          "![cache](https://cache.example/a.png) and [docs](https://cache.example)",
          3,
        ),
      ],
    });
    const find = host.open("find");
    await host.run("find", { query: "cache" });
    // An address is no text on the screen; a message with nothing else is one match.
    expect(find.read().state).toMatchObject({
      statusLabel: "8 of 8",
      messageId: "c",
      isShown: false,
    });
    await host.run("findStep", { direction: "older" });
    // The link's words, and all of the code.
    expect(find.read().state).toMatchObject({ messageId: "b", occurrence: 2, isShown: true });
    find.close();
  });

  it("does not count the language of a code block", async () => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [said("a", "assistant", "The ts one:\n\n```ts\nconst ts = 1;\n```", 1)],
    });
    const find = host.open("find");
    await host.run("find", { query: "ts" });
    expect(find.read().state).toMatchObject({ statusLabel: "2 of 2", occurrence: 1 });
    find.close();
  });

  it("knows that a cut message can hold more", async () => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        { ...said("a", "assistant", "Its start", 1), textPreview: { fullLength: 40_000 } },
      ],
    });
    const find = host.open("find");
    host.setConnected(false);
    await host.run("find", { query: "needle" });
    expect(find.read().state.statusLabel).toBe("No results in the loaded messages");
    find.close();
  });

  it("goes back to the only match", async () => {
    const find = host.open("find");
    await host.run("find", { query: "folder" });
    const { canStep, step } = find.read().state;
    expect(canStep).toBe(true);
    await host.run("findStep", { direction: "older" });
    expect(find.read().state).toMatchObject({ statusLabel: "1 of 1", messageId: "b" });
    expect(find.read().state.step).not.toBe(step);
    find.close();
  });

  it("enters a message that was not loaded at its end when it goes up", async () => {
    host.sync({ latestTurn: turn("completed"), messages: [said("b", "user", "cache", 2)] });
    host.machine.orchestration.searchThreadMessages.mockResolvedValue([
      { threadId: THREAD, messageId: "a", snippet: "", timestamp: at(1) },
    ]);
    const find = host.open("find");
    await host.run("find", { query: "cache" });
    await vi.waitFor(() => expect(find.read().state.statusLabel).toBe("2 of 2 or more"));
    await host.run("findStep", { direction: "older" });
    expect(find.read().state).toMatchObject({ statusLabel: "1 of 2 or more", messageId: "a" });
    host.sync({
      messages: [
        said("a", "assistant", "cache, cache and cache", 1),
        said("b", "user", "cache", 2),
      ],
    });
    await vi.waitFor(() =>
      expect(find.read().state).toMatchObject({ statusLabel: "3 of 4", messageId: "a" }),
    );
    find.close();
  });

  it("says when the machine was not asked, and asks once it is back", async () => {
    const messages = [said("b", "user", "cache", 2)];
    host.sync({ latestTurn: turn("completed"), messages }, { hasMoreBefore: true });
    const find = host.open("find");
    host.setConnected(false);
    await host.run("find", { query: "cache" });
    expect(find.read().state.statusLabel).toBe("1 of 1 or more");
    await host.run("find", { query: "needle" });
    expect(find.read().state.statusLabel).toBe("No results in the loaded messages");
    host.machine.orchestration.searchThreadMessages.mockResolvedValue([
      { threadId: THREAD, messageId: "a", snippet: "", timestamp: at(1) },
    ]);
    host.setConnected(true);
    await vi.waitFor(() => expect(find.read().state.statusLabel).toBe("1 of 1 or more"));
    expect(host.machine.orchestration.searchThreadMessages).toHaveBeenCalledOnce();
    find.close();
  });

  // Without older ones there can be a gap: a jump loads what is around an old message.
  it.each([{ hasMoreBefore: true }, { hasMoreBefore: false }])(
    "says when the machine found more than it names (%o)",
    async (history) => {
      host.sync({}, history);
      host.machine.orchestration.searchThreadMessages.mockResolvedValue(
        Array.from({ length: 50 }, (_, index) => ({
          ...{ threadId: THREAD, snippet: "", timestamp: at(0) },
          messageId: `old-${index}`,
        })),
      );
      const find = host.open("find");
      await host.run("find", { query: "cache" });
      await vi.waitFor(() => expect(find.read().state.statusLabel).toBe("53 of 53 or more"));
      find.close();
    },
  );

  it("forgets the search with the bar", async () => {
    const first = host.open("find");
    await host.run("find", { query: "c" });
    first.close();
    expect(host.open("find").read().state.statusLabel).toBe("");
    await host.run("findStep", { direction: "older" });
  });
});

describe("the words", () => {
  it("follow the language", async () => {
    const words = host.open("words", {});
    const find = host.open("find");
    await host.run("find", { query: "nowhere" });
    expect(words.read().state).toMatchObject({ findInChat: "Find in chat" });
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      expect(words.read().state).toMatchObject({ findInChat: "Im Chat suchen" });
      await vi.waitFor(() => expect(find.read().state.statusLabel).toBe("Keine Treffer"));
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
      find.close();
    }
  });
});

describe("a goal", () => {
  const goal = (more: Record<string, unknown> = {}) => ({
    objective: "All tests pass",
    status: "active",
    tokenBudget: null,
    tokensUsed: 12_000,
    timeUsedSeconds: 60,
    createdAt: at(1),
    updatedAt: at(1),
    ...more,
  });
  const chat = (value: unknown, running = false) =>
    host.sync({
      messages: [said("a", "user", "Hi", 1)],
      goal: value,
      ...(running ? { latestTurn: turn("running"), session: session("running") } : {}),
    });
  const goalOf = () => host.open("goal").read().state;
  const sentOf = (type: string) => host.commands().filter((sent) => sent.type === type);

  it("says where it stands, with a clock while the agent works on it", () => {
    chat(goal({ tokenBudget: 50_000 }), true);
    expect(goalOf()).toMatchObject({
      goal: {
        objective: "All tests pass",
        heading: "Pursuing goal",
        tone: "working",
        elapsedLabel: null,
        facts: ["12k of 50k tokens"],
        note: null,
      },
      canSet: true,
      problem: null,
    });
    // The turn began a second into the hour, after a minute the machine had counted.
    expect(goalOf().goal?.runningSince).toBe(at(-59));
    // A report within the turn already holds the turn's time so far.
    chat(goal({ timeUsedSeconds: 100, updatedAt: at(41) }), true);
    expect(goalOf().goal?.runningSince).toBe(at(-59));
    chat(goal({ tokenBudget: 50_000 }), true);
    expect(host.open("header").read().state.goal).toEqual({
      label: "Pursuing goal",
      live: true,
      accessibilityLabel: "Pursuing goal: All tests pass. Show the goal.",
    });

    chat(goal({ status: "paused", checks: 2, lastCheck: "One fails." }));
    expect(goalOf().goal).toMatchObject({
      heading: "Goal paused",
      runningSince: null,
      // An agent that checks its goals does not count them.
      elapsedLabel: null,
      facts: ["2 unmet checks"],
      lastCheck: "One fails.",
      actions: [{ id: "resume" }, { id: "clear" }],
    });
    chat(null);
    expect(goalOf().goal).toBeNull();
    expect(host.open("header").read().state.goal).toBeNull();
  });

  it("is set, paused, resumed and cleared by the rules of /goal", async () => {
    chat(null);
    await expect(host.run("changeGoal", { action: "pause" })).resolves.toMatchObject({
      error: { code: "not-ready" },
    });
    await host.run("setGoal", { objective: " All tests pass " });
    expect(sentOf("thread.goal.set").at(-1)).toMatchObject({
      objective: "All tests pass",
      status: "active",
      startTurn: true,
    });
    await expect(host.run("setGoal", { objective: "x".repeat(4_001) })).resolves.toMatchObject({
      error: { message: "This goal is too long. Shorten it." },
    });
    chat(goal());
    await host.run("changeGoal", { action: "pause" });
    expect(sentOf("thread.goal.set").at(-1)).toMatchObject({ status: "paused" });
    chat(goal({ status: "blocked" }), true);
    await host.run("changeGoal", { action: "resume" });
    const resumed = sentOf("thread.goal.set").at(-1);
    expect(resumed).toMatchObject({ status: "active" });
    // The turn that runs takes it up.
    expect(resumed).not.toHaveProperty("startTurn");
    await host.run("changeGoal", { action: "clear" });
    expect(sentOf("thread.goal.clear")).toHaveLength(1);
  });

  it("sends a change again that did not arrive, whatever it was", async () => {
    const failed = (action: string) =>
      goal({ synchronization: { requestId: "r", state: "failed", action, error: "No answer." } });
    chat(failed("clear"));
    expect(goalOf().goal).toMatchObject({
      heading: "Goal change failed",
      tone: "attention",
      note: "No answer.",
      failed: true,
    });
    await host.run("changeGoal", { action: "retry" });
    expect(sentOf("thread.goal.clear")).toHaveLength(1);
    chat(failed("set"));
    await host.run("changeGoal", { action: "retry" });
    expect(sentOf("thread.goal.set").at(-1)).toMatchObject({ startTurn: true });

    chat(goal({ synchronization: { requestId: "r", state: "pending", action: "set" } }));
    expect(goalOf()).toMatchObject({
      canSet: false,
      goal: { actions: [{ enabled: false }, { id: "retry", enabled: true }, { enabled: false }] },
    });
  });

  it("cannot be changed from a phone that lost its machine", async () => {
    chat(goal());
    host.goOffline();
    expect(goalOf()).toMatchObject({ canSet: false, problem: "Reconnect to change the goal." });
    await expect(host.run("changeGoal", { action: "clear" })).resolves.toMatchObject({
      error: { message: "Reconnect to change the goal." },
    });
    expect(sentOf("thread.goal.clear")).toEqual([]);
  });
});

describe("a watched pull request", () => {
  const URL_77 = "https://github.example.invalid/demo/webshop/pull/77";
  const watching = (more: Record<string, unknown> = {}) => ({
    watchId: "github.example.invalid/demo/webshop#77",
    number: 77,
    url: URL_77,
    worktreeId: "own",
    startedAt: at(1),
    startedBy: "user",
    news: false,
    autoFix: { status: "watching", pauseReason: null, attempts: 0, maxAttempts: 3 },
    headSha: "abc",
    failingChecks: 0,
    passed: false,
    conflicting: false,
    delivering: false,
    lastChangeAt: null,
    ...more,
  });
  const fixing = (status: string, more: Record<string, unknown> = {}) =>
    watching({
      autoFix: { status, pauseReason: null, attempts: 2, maxAttempts: 3, ...more },
    });
  const chat = (active: ReadonlyArray<unknown>, ended: ReadonlyArray<unknown> = []) =>
    host.sync({ worktreeId: "own", pullRequestWatches: { active, ended } });
  const watchOf = () => host.open("pullRequestWatch").read().state.watch;
  const entryOf = () => host.open("header").read().state.watch;
  const sent = () => host.machine.sourceControl.setPullRequestWatch.mock.calls.map(([to]) => to);
  beforeEach(() => {
    host.setConfig((config) => ({ ...config, pullRequestWatch: { available: true } }));
  });

  it("says what the machine does about it, and shows under the header what matters", () => {
    chat([]);
    expect(watchOf()).toBeNull();
    expect(entryOf()).toBeNull();

    chat([watching()]);
    expect(watchOf()).toEqual({
      title: "Pull request #77",
      autoFix: { label: "Auto-fix CI", isOn: true },
      status: "Watching the checks",
      tone: "muted",
      detail: "Starts a fix turn when checks fail, up to 3 attempts",
      actions: [
        {
          id: "stop",
          label: "Stop watching",
          detail: "The agent is no longer woken for this pull request.",
        },
      ],
      enabled: true,
      note: null,
      error: null,
    });
    expect(entryOf()).toMatchObject({ label: "#77 Auto-fix on", prominent: false });

    chat([fixing("fixing")]);
    expect(watchOf()).toMatchObject({ status: "Fixing CI · attempt 2 of 3", tone: "working" });
    expect(entryOf()).toEqual({
      label: "#77 Fixing 2/3",
      tone: "working",
      prominent: true,
      accessibilityLabel: "Pull request 77: Fixing CI · attempt 2 of 3. Show what is watched.",
    });

    chat([fixing("paused", { pauseReason: "no-push" })]);
    expect(watchOf()).toMatchObject({
      status: "Auto-fix paused: the fix turn ended without a push",
      tone: "attention",
      actions: [{ id: "resume" }, { id: "stop" }],
    });

    // A machine that knows no watches shows none.
    host.setConfig((config) => config);
    expect(watchOf()).toBeNull();
  });

  it("offers no fixes for a pull request another chat's checkout has", async () => {
    chat([watching({ worktreeId: "other", autoFix: null, news: true })]);
    expect(watchOf()).toMatchObject({
      autoFix: null,
      note: "Auto-fix CI runs in the chat whose workspace has this pull request.",
      actions: [{ id: "stop" }],
    });
    await expect(host.run("setPullRequestWatch", { action: "auto-fix-on" })).resolves.toMatchObject(
      { error: { code: "not-ready" } },
    );
    expect(sent()).toEqual([]);
  });

  it("moves the switch at once, and back when the machine refuses", async () => {
    chat([watching()]);
    let answer = (_: Record<string, never>) => {};
    host.machine.sourceControl.setPullRequestWatch.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    const topic = host.open("pullRequestWatch");
    const off = host.run("setPullRequestWatch", { action: "auto-fix-off" });
    await vi.waitFor(() =>
      expect(topic.read().state.watch).toMatchObject({ autoFix: { isOn: false }, enabled: false }),
    );
    answer({});
    await off;
    // The machine took it, the chat does not say so yet.
    expect(watchOf()).toMatchObject({ autoFix: { isOn: false }, enabled: true });
    chat([watching({ autoFix: null, news: true })]);
    expect(watchOf()).toMatchObject({ autoFix: { isOn: false } });

    host.machine.sourceControl.setPullRequestWatch.mockRejectedValueOnce(
      Object.assign(new Error("no"), { detail: "Only an active chat watches pull requests." }),
    );
    await host.run("setPullRequestWatch", { action: "auto-fix-on" });
    expect(watchOf()).toMatchObject({
      autoFix: { isOn: false },
      error: "Could not change Auto-fix CI for #77. Only an active chat watches pull requests.",
    });
    await host.run("setPullRequestWatch", { action: "stop" });
    expect(watchOf()?.error).toBeNull();
    const target = { threadId: THREAD, number: 77, url: URL_77 };
    expect(sent()).toEqual([
      { ...target, autoFix: false },
      { ...target, autoFix: true },
      { ...target, news: false, autoFix: false },
    ]);
    topic.close();
  });

  it("forgets a change once the chat has answered it", async () => {
    const none = () => host.sync({ worktreeId: "own", pullRequestWatches: undefined });
    host.sync(
      {},
      {
        worktrees: [
          {
            ...{ worktreeId: "own", projectId: "project-1", branch: "fix/build" },
            ...{ worktreePath: null, origin: "branch", prNumber: 77, prState: "open" },
            ...{ issueNumber: null, prTitle: null, issueTitle: null, archivedAt: null },
            ...{ createdAt: at(0), updatedAt: at(0), manualPosition: 0 },
          },
        ],
      },
    );
    none();
    const topic = host.open("pullRequestWatch");
    expect(topic.read().state.watch).toMatchObject({ autoFix: { isOn: false } });
    await host.run("setPullRequestWatch", { action: "auto-fix-on" });
    await vi.waitFor(() =>
      expect(topic.read().state.watch).toMatchObject({ autoFix: { isOn: true } }),
    );
    chat([watching()]);
    await host.settle();
    // Turned off on another device; a day later nothing tells of it any more.
    chat([], [{ watchId: "x", number: 77, reason: "unwatched", endedAt: at(2) }]);
    expect(watchOf()).toMatchObject({
      status: "Stopped watching: turned off",
      autoFix: { isOn: false },
    });
    none();
    await host.settle();
    expect(topic.read().state.watch).toMatchObject({ autoFix: { isOn: false } });
    topic.close();
  });

  it("says why it ended, and takes no change without the machine", async () => {
    chat([], [{ watchId: "x", number: 77, reason: "merged", endedAt: at(2) }]);
    // Nothing names the pull request once its workspace is gone.
    expect(watchOf()).toBeNull();
    chat([watching()]);
    host.goOffline();
    expect(watchOf()).toMatchObject({
      enabled: false,
      note: "Reconnect to change what is watched.",
    });
    expect(entryOf()).toMatchObject({ tone: "muted", prominent: false });
    await expect(host.run("setPullRequestWatch", { action: "stop" })).resolves.toMatchObject({
      error: { message: "Reconnect to change what is watched." },
    });
    expect(sent()).toEqual([]);
  });
});

it("names the app that started the chat", () => {
  const id = "message-agent-control-op-app:claude:Claude%20Desktop-create-0";
  host.sync({ messages: [said(id, "user", "Look into it", 1), said("b", "user", "And this", 2)] });
  expect(
    host
      .open("timeline")
      .read()
      .lists.rows.map(({ message: shown }) => shown?.startedBy),
  ).toEqual(["Started by Claude Desktop", null]);
});

describe("agents", () => {
  it("lists the subagents a step started and offers them in the header", () => {
    host.sync({
      latestTurn: turn("running"),
      session: session("running"),
      messages: [said("a", "user", "Look into it", 1)],
      activities: [
        activity("t1", "task.started", {
          taskId: "task-1",
          agentKind: "agent",
          title: "Read the logs",
        }),
      ],
    });
    const agents = host.open("agents").read();
    expect(agents.lists.agents).toHaveLength(1);
    expect(agents.lists.agents[0]).toMatchObject({ threadId: null, tone: "working" });
    expect(agents.state.sections[0]).toMatchObject({ title: "Subagents" });
    expect(host.open("header").read().state).toMatchObject({
      agents: { label: "1 agent active", live: true },
      parent: null,
    });
  });

  const work = (more: Record<string, unknown> = {}) =>
    host.sync({
      latestTurn: turn("running"),
      session: { ...session("running"), runtimeSessionId: RuntimeSessionId.make("runtime-1") },
      messages: [said("a", "user", "Look into it", 1)],
      activities: [
        activity("t1", "task.started", {
          taskId: "task-1",
          agentKind: "agent",
          title: "Read the logs",
          runtimeSessionId: "runtime-1",
          canStop: true,
          canMessage: true,
          ...more,
        }),
      ],
    });
  const row = (agents: ReturnType<typeof host.open>) =>
    (agents.read().lists.agents as ReadonlyArray<WireAgent>)[0]!;

  it("stops one agent, and says so until it settled", async () => {
    work();
    const agents = host.open("agents");
    const { id, stopLabel } = row(agents);
    expect(stopLabel).toBe("Stop Read the logs");
    const refusal = Promise.withResolvers<never>();
    host.machine.orchestration.stopBackgroundTask.mockReturnValueOnce(refusal.promise);
    await host.run("stopAgent", { agentId: id });
    // A second tap sends nothing.
    await host.run("stopAgent", { agentId: id });
    expect(host.machine.orchestration.stopBackgroundTask).toHaveBeenCalledTimes(1);
    expect(host.machine.orchestration.stopBackgroundTask).toHaveBeenCalledWith({
      threadId: HERE.threadId,
      taskId: "task-1",
      expected: { runtimeSessionId: "runtime-1", attempt: 0 },
    });
    expect(row(agents)).toMatchObject({ stopping: true, note: null });

    refusal.reject({ reason: "session-not-found" });
    await vi.waitFor(() =>
      expect(row(agents)).toMatchObject({
        stopping: false,
        note: "This agent's session has ended.",
      }),
    );
  });

  it("says when an agent did not confirm that it stopped", async () => {
    work();
    const agents = host.open("agents");
    vi.useFakeTimers();
    try {
      await host.run("stopAgent", { agentId: row(agents).id });
      expect(row(agents).stopping).toBe(true);
      await vi.advanceTimersByTimeAsync(STOP_UNCONFIRMED_MS);
      expect(row(agents)).toMatchObject({
        stopping: false,
        note: "The agent has not confirmed that it stopped. You can try again.",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves an agent a message, or says why it did not go", async () => {
    work();
    const { id, takesMessages } = row(host.open("agents"));
    expect(takesMessages).toBe(true);
    await expect(
      host.run("messageAgent", { agentId: id, text: " Skip the old ones " }),
    ).resolves.toEqual({ value: { note: "Sent. The agent reads it at its next step." } });
    expect(host.machine.orchestration.messageBackgroundTask).toHaveBeenCalledWith({
      threadId: HERE.threadId,
      taskId: "task-1",
      text: "Skip the old ones",
      expected: { runtimeSessionId: "runtime-1", attempt: 0 },
    });
    host.machine.orchestration.messageBackgroundTask.mockRejectedValueOnce({
      reason: "task-ended",
    });
    await expect(host.run("messageAgent", { agentId: id, text: "Hi" })).resolves.toMatchObject({
      error: { message: "This agent no longer runs." },
    });
    await expect(
      host.run("messageAgent", { agentId: id, text: "x".repeat(8001) }),
    ).resolves.toMatchObject({
      error: { message: "This message is too long for an agent." },
    });
  });

  it("offers neither for an agent of an earlier session, nor one its provider does not let", () => {
    for (const more of [{ runtimeSessionId: "runtime-0" }, { canStop: false, canMessage: false }]) {
      work(more);
      expect(row(host.open("agents"))).toMatchObject({ stopLabel: null, takesMessages: false });
    }
  });

  it("offers no agents where there are none", () => {
    expect(host.open("agents").read().lists.agents).toEqual([]);
    expect(host.open("header").read().state.agents).toBeNull();
  });
});

const PAGE = {
  type: "file",
  id: "page",
  name: "report.html",
  mimeType: "text/html",
  sizeBytes: 11,
  htmlRender: { title: "Report", height: 300 },
};

describe("artifacts", () => {
  const publish = () =>
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        message("mine", "user", "Here", { attachments: [{ ...PAGE, id: "own" }] }),
        message("reply", "assistant", "Done", { attachments: [PAGE] }),
      ],
    });

  /** What the page in the reply posts, right after a tap in it unless said otherwise. */
  const say = (
    posted: unknown,
    {
      tapped = true,
      width = null,
      messageId = "reply",
      attachmentId = "page",
    }: {
      tapped?: boolean;
      width?: number | null;
      messageId?: string;
      attachmentId?: string;
    } = {},
  ) =>
    host.run("pageSaid", {
      messageId,
      attachmentId,
      pageId: "view",
      message: typeof posted === "string" ? posted : JSON.stringify(posted),
      tapped,
      width,
    });

  it("lists what the agent published and not what the reader sent", () => {
    publish();
    expect(host.open("artifacts").read()).toMatchObject({
      state: { older: { available: false, loading: false } },
      lists: {
        artifacts: [
          {
            id: "reply:page",
            title: "Report",
            detail: "Page · 11 B",
            moreLabel: "More for Report",
          },
        ],
      },
    });
  });

  it("shows a page inside a frame of its own", async () => {
    publish();
    host.machine.chatAttachments.readChunk.mockResolvedValue({
      dataBase64: btoa('<p>"Hi"</p>'),
      offset: 0,
      nextOffset: null,
      totalBytes: 11,
    });
    const answered = await host.run("readPage", {
      messageId: "reply",
      attachmentId: "page",
      dark: true,
      inPlace: false,
      backgrounds: { dark: "#0a0a0a", light: "#f2f2f7" },
    });
    expect(JSON.stringify(answered)).toContain("allow-scripts allow-forms");
    expect(JSON.stringify(answered)).toContain("&lt;p&gt;&quot;Hi&quot;&lt;/p&gt;");
    // In the conversation the frame is the same; only the reader's zoom is off.
    const inPlace = await host.run("readPage", {
      messageId: "reply",
      attachmentId: "page",
      dark: true,
      inPlace: true,
      backgrounds: { dark: "#0a0a0a", light: "#f2f2f7" },
    });
    const html = (answer: unknown) => (answer as { value: { html: string } }).value.html;
    const frameOf = (answer: unknown) => html(answer).slice(html(answer).indexOf("<iframe"));
    expect(frameOf(inPlace)).toBe(frameOf(answered));
    expect(html(inPlace)).toContain("user-scalable=no");
    expect(html(answered)).not.toContain("user-scalable=no");
    // The page lies on the app's own background, in both appearances.
    expect(html(answered)).toContain("#0a0a0a");
    expect((answered as { value: { lightTheme: string } }).value.lightTheme).toContain("#f2f2f7");
  });

  it("opens only the web addresses a page asks for", async () => {
    const ask = async (url: string) =>
      say({ jsonrpc: "2.0", id: 1, method: "ui/open-link", params: { url } });
    expect(await ask("https://example.com/a")).toMatchObject({
      value: { url: "https://example.com/a" },
    });
    expect(await ask("ryco://pair")).toMatchObject({ value: { url: null } });
    const link = { method: "ui/open-link", params: { url: "https://example.com/a" } };
    expect(await say({ jsonrpc: "2.0", id: 1, ...link }, { tapped: false })).toMatchObject({
      value: { url: null },
    });
    expect(await say("nonsense")).toEqual(await say({ jsonrpc: "2.0", method: "ui/else" }));
  });

  it("lists the pages of a turn under its reply only when there are several", () => {
    const carrier = (id: string) =>
      message(id, "assistant", " ", { attachments: [{ ...PAGE, id: `page-${id}` }] });
    const listed = (...pages: string[]) => {
      host.sync({
        latestTurn: turn("completed"),
        messages: [
          message("mine", "user", "Here"),
          ...pages.map(carrier),
          message("reply", "assistant", "Done"),
        ],
      });
      const rows = host.open("timeline").read().lists.rows;
      return rows
        .find((row) => row.message?.messageId === "reply")
        ?.message?.attachments.map(({ messageId, id, frames }) => [messageId, id, frames]);
    };
    expect(listed("one")).toEqual([]);
    // Each is read from the message that brought it.
    expect(listed("one", "two")).toEqual([
      ["one", "page-one", null],
      ["two", "page-two", null],
    ]);
  });

  it("gives a page its frame in the conversation before and after it is read", async () => {
    const heights = [
      [320, 700],
      [390, 500],
    ];
    const sized = { ...PAGE, htmlRender: { title: "Report", height: 900, heights } };
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        message("mine", "user", "Here", { attachments: [sized] }),
        message("reply", "assistant", "Done", { attachments: [sized] }),
      ],
    });
    const rows = host.open("timeline").read().lists.rows;
    const frames = rows.map((row) => row.message?.attachments[0]?.frames);
    expect(frames).toEqual([
      null,
      [
        { maxWidth: 319, height: 700 },
        { maxWidth: 320, height: 700 },
        { maxWidth: 389, height: 700 },
        { maxWidth: 390, height: 500 },
        { maxWidth: 100_000, height: 700 },
      ],
    ]);
    const size = (height: number) => ({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height },
    });
    expect(await say(size(200), { tapped: false, width: 361 })).toMatchObject({
      value: { frame: { height: 200, scrolls: false } },
    });
    expect(await say(size(9000), { tapped: false, width: 361 })).toMatchObject({
      value: { frame: { height: HTML_RENDER_MAX_HEIGHT, scrolls: true } },
    });
    expect(await say(size(200), { tapped: false })).toMatchObject({ value: { frame: null } });
  });

  describe("a page's message to the chat", () => {
    const send = (text: string, id = "m1") => ({
      jsonrpc: "2.0",
      id,
      method: "ui/message",
      params: { role: "user", content: [{ type: "text", text }] },
    });
    type Answer = { value: { reply: string | null; ask: WirePageAsk | null } };
    const valueOf = async (answer: Promise<unknown>) => ((await answer) as Answer).value;
    const answer = (askId: string, yes: boolean, pageId = "view") =>
      valueOf(host.run("answerPage", { pageId, askId, send: yes }));
    const queued: string[] = [];
    let takes = true;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
      queued.length = 0;
      takes = true;
      host.connectComposer({
        queueText: (_key, text) => takes && queued.push(text) > 0,
      });
      publish();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("goes only after the reader saw the exact text and said yes", async () => {
      const { ask, reply } = await valueOf(say(send("Option B\nwith notes")));
      expect(reply).toBeNull();
      expect(ask).toMatchObject({
        title: "Send this message?",
        text: "Option B\nwith notes",
        caption: "2 lines, 19 characters",
        delayMs: 1000,
      });
      expect(ask!.detail).toContain("“Report”");
      expect(queued).toEqual([]);
      // A yes in the first second is the tap that asked, not an answer.
      const again = await answer(ask!.id, true);
      expect(again.ask).toMatchObject({ text: "Option B\nwith notes" });
      expect(queued).toEqual([]);
      vi.setSystemTime(Date.now() + 1500);
      expect(await answer(ask!.id, true)).toEqual({ reply: null, ask: null, problem: null });
      expect(await answer(again.ask!.id, true, "another view")).toMatchObject({ reply: null });
      const sent = await answer(again.ask!.id, true);
      expect(queued).toEqual(["Option B\nwith notes"]);
      expect(sent).toMatchObject({ ask: null });
      expect(sent.reply).toContain('"id":"m1"');
      expect(sent.reply).not.toContain("error");
      await answer(again.ask!.id, true);
      expect(queued).toHaveLength(1);
    });

    it("asks nothing without a tap, for another message, or right after a no", async () => {
      expect(await valueOf(say(send("A"), { tapped: false }))).toMatchObject({
        ask: null,
        reply: expect.stringContaining("Messages send only from a click"),
      });
      const { ask } = await valueOf(say(send("A")));
      expect(await valueOf(say(send("B", "m2")))).toMatchObject({
        ask: null,
        reply: expect.stringContaining("Another message is waiting"),
      });
      expect((await answer(ask!.id, false)).reply).toContain("You cancelled the message.");
      vi.setSystemTime(Date.now() + 2000);
      expect(await valueOf(say(send("A")))).toMatchObject({
        ask: null,
        reply: expect.stringContaining("Try again in a moment"),
      });
      expect(queued).toEqual([]);
    });

    it("is refused for a page the agent did not make here, and by a chat that takes none", async () => {
      expect(
        await valueOf(say(send("A"), { messageId: "mine", attachmentId: "own" })),
      ).toMatchObject({
        ask: null,
        reply: expect.stringContaining("not available here"),
      });
      const { ask } = await valueOf(say(send("A")));
      takes = false;
      vi.setSystemTime(Date.now() + 1500);
      expect(await answer(ask!.id, true)).toMatchObject({
        reply: expect.stringContaining("The message was not sent."),
        problem: "This chat takes no messages right now.",
      });
      expect(queued).toEqual([]);
    });
  });
});

describe("forking", () => {
  const forkable = (fields: Parameters<typeof host.sync>[0] = {}) => {
    host.setConfig((config) => ({
      ...config,
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, threadFork: true },
      },
    }));
    host.sync({
      latestTurn: turn("completed", { assistantMessageId: "reply" }),
      messages: [said("ask", "user", "Do it", 1), said("reply", "assistant", "Done it", 2)],
      ...fields,
    });
  };

  it("keeps the copy of a temporary chat in the same checkout", () => {
    const rule = { afterMinutes: 60, onClose: false, onSettle: false };
    host.machine.vcs.refreshStatus.mockReturnValue(new Promise(() => undefined));
    forkable({ temporary: { rule, since: "2026-01-01T00:00:00.000Z" } });
    const { destinations } = host.open("fork", { messageId: "reply" }).read().state;
    expect(destinations.map(({ id }) => id)).toEqual(["current-checkout"]);
  });

  it("is offered on a finished reply of a machine that can", () => {
    const rows = () =>
      host
        .open("timeline")
        .read()
        .lists.rows.map((row) => row.message?.forkMessageId);
    host.sync({
      latestTurn: turn("completed", { assistantMessageId: "reply" }),
      messages: [said("ask", "user", "Do it", 1), said("reply", "assistant", "Done it", 2)],
    });
    expect(rows()).toEqual([null, null]);
    forkable();
    expect(rows()).toEqual([null, "reply"]);
    expect(host.open("header").read().state.forkMessageId).toBe("reply");
  });

  it("forks at the reply and says why it did not", async () => {
    host.machine.threads.fork.mockRejectedValue(new Error("No room."));
    host.machine.vcs.refreshStatus.mockReturnValue(new Promise(() => undefined));
    forkable();
    const form = host.open("fork", { messageId: "reply" });
    expect(form.read().state).toMatchObject({
      sourceTitle: "Fix the build",
      excerpt: "Done it",
      canSubmit: true,
      forkedThreadId: null,
    });
    expect(form.read().state.destinations.find(({ selected }) => selected)?.id).toBe(
      "current-checkout",
    );
    await host.run("submitFork", { messageId: "reply", name: "Try again" });
    await vi.waitFor(() => expect(form.read().state.notice).not.toBeNull());
    expect(host.machine.threads.fork).toHaveBeenCalledWith(
      expect.objectContaining({ sourceThreadId: HERE.threadId, sourceMessageId: "reply" }),
    );
    form.close();
  });
});
