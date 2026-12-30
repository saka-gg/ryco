import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { AppLifecycleService } from "@ryco/client-runtime/platform";
import { usageSummaryCache } from "@ryco/client-runtime/usage";
import {
  ProjectId,
  ProviderInstanceId,
  USAGE_CONTRACT_VERSION,
  WorktreeId,
  type ServerProvider,
  type StatisticsDailyBucket,
  type StatisticsSnapshot,
  type UsageDailyBucket,
  type UsageSummary,
} from "@ryco/contracts";
import { ProviderDriverKind } from "@ryco/contracts/provider-instance";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LAPTOP, startMachinesHost, STUDIO, thread } from "../../../test/support/chatsHost.ts";
import { usageContract } from "./contract.ts";
import { usageFeature } from "./feature.ts";
import { LIMITS_AUTO_REFRESH_INTERVAL_MS } from "./model/usageTabModel.ts";

const START = Date.UTC(2026, 7, 11, 10);
const at = (minutes: number) => new Date(START + minutes * 60_000);

const provider = (fields: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  displayName: "Codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated", email: "me@example.test" },
  checkedAt: new Date().toISOString(),
  models: [],
  slashCommands: [],
  skills: [],
  rateLimits: {
    planType: "plus",
    primary: { usedPercent: 92, windowDurationMins: 300, resetsAt: at(60).getTime() / 1000 },
    secondary: { usedPercent: 40, windowDurationMins: 10_080 },
  },
  ...fields,
});

const usageBucket = (fields: Partial<UsageDailyBucket>): UsageDailyBucket => ({
  sourceId: "claude",
  date: "2026-08-10",
  provider: "claude",
  model: "claude-opus-4-1",
  tokens: {
    uncachedInputTokens: 1_000,
    cachedInputTokens: 3_000,
    cacheCreationInputTokens: 0,
    outputTokens: 500,
    totalTokens: 4_500,
  },
  responseCount: 3,
  sessionCount: 1,
  pricedTokenCount: 4_500,
  unpricedTokenCount: 0,
  estimatedCostUsd: 1.5,
  costSource: "litellm",
  ...fields,
});

const source = (id: "claude" | "codex"): UsageSummary["sources"][number] => ({
  sourceId: id,
  provider: id,
  status: "complete",
  deduplicationKind: "physical",
  transcriptFileCount: 1,
  reusedCacheFileCount: 2,
  parsedFileCount: 1,
  skippedLineCount: 0,
  malformedLineCount: 0,
  distinctSessionCount: 1,
  distinctResponseCount: 3,
  scanStartedAt: "2026-08-11T09:00:00.000Z",
  scanFinishedAt: "2026-08-11T09:00:00.000Z",
  scanDurationMs: 0,
});

const usageSummary = (): UsageSummary => ({
  contractVersion: USAGE_CONTRACT_VERSION,
  startDate: "2026-08-09",
  endDate: "2026-08-11",
  timeZone: "UTC",
  generatedAt: "2026-08-11T09:00:00.000Z",
  scanDurationMs: 0,
  sources: [source("claude"), source("codex")],
  buckets: [
    usageBucket({}),
    usageBucket({ sourceId: "codex", provider: "codex", model: "gpt-5-codex", date: "2026-08-11" }),
  ],
  pricing: { state: "live", recognizedModelCount: 2, unrecognizedModelCount: 0 },
});

const workBucket = (fields: Partial<StatisticsDailyBucket>): StatisticsDailyBucket => ({
  date: "2026-08-10",
  projectId: ProjectId.make("ryco"),
  model: "gpt-5",
  provider: "codex",
  inputTokens: 100,
  outputTokens: 50,
  cachedInputTokens: 0,
  reasoningTokens: 0,
  totalTokens: 150,
  turns: 4,
  activeMs: 90 * 60_000,
  toolUses: 7,
  filesChanged: 3,
  additions: 120,
  deletions: 30,
  commits: 0,
  pushes: 0,
  threadsCreated: 1,
  ...fields,
});

const statistics = (): StatisticsSnapshot => ({
  generatedAt: "2026-08-11T10:00:00.000Z",
  projects: [
    { id: ProjectId.make("ryco"), title: "ryco" },
    { id: ProjectId.make("site"), title: "A site with a long title" },
  ],
  models: [],
  dailyBuckets: [
    workBucket({}),
    workBucket({ projectId: ProjectId.make("site"), date: "2026-08-11", turns: 1 }),
  ],
  worktrees: { created: 5, archived: 2, active: 3, openPrs: 1 },
  totals: {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    turns: 0,
    activeMs: 0,
    toolUses: 0,
    filesChanged: 0,
    additions: 0,
    deletions: 0,
    commits: 0,
    pushes: 0,
    threads: 0,
    projects: 0,
  },
  recentPullRequests: [
    {
      worktreeId: WorktreeId.make("wt"),
      branch: "feature",
      projectId: ProjectId.make("ryco"),
      projectTitle: "ryco",
      prNumber: 7,
      prTitle: "Add usage",
      prState: "merged",
      createdAt: "2026-08-10T10:00:00.000Z",
      updatedAt: "2026-08-10T10:00:00.000Z",
      active: true,
    },
  ],
});

const server = {
  refreshProviders: vi.fn<() => Promise<unknown>>(),
  readCliProxyHubs: vi.fn(async () => ({ hubs: [] })),
  getUsageSummary: vi.fn(async (): Promise<UsageSummary> => usageSummary()),
  getStatistics: vi.fn(async (): Promise<StatisticsSnapshot> => statistics()),
  readCodexResetCredits: vi.fn(async () => ({
    accountBinding: "account-a",
    accountLabel: "me@example.test",
    credits: { availableCount: 2, credits: [] },
  })),
  consumeCodexResetCredit: vi.fn(async () => ({ outcome: "reset" })),
};

type LifecycleEvent = Parameters<Parameters<AppLifecycleService["subscribe"]>[0]>[0];
const lifecycleListeners = new Set<(event: LifecycleEvent) => void>();
const emitLifecycle = (event: LifecycleEvent) => {
  for (const listener of lifecycleListeners) listener(event);
};
const appLifecycle: AppLifecycleService = {
  isForeground: () => true,
  isOnline: () => true,
  subscribe: (listener) => {
    lifecycleListeners.add(listener);
    return () => lifecycleListeners.delete(listener);
  },
};

const start = async (...machines: ReadonlyArray<"studio" | "laptop">) => {
  const host = await startMachinesHost(usageContract, usageFeature, {
    api: { server },
    appLifecycle,
  });
  onTestEnd = host.dispose;
  for (const machine of machines) {
    const [id, label] =
      machine === "studio" ? ([STUDIO, "Studio"] as const) : ([LAPTOP, "Laptop"] as const);
    host.addMachine(id, label);
    host.sync([thread("a")], { environmentId: id });
  }
  const screen = host.open("screen", {});
  /** Waits until the content is of this kind, and returns it. */
  const content = <Kind extends ReturnType<typeof screen.read>["state"]["content"]["kind"]>(
    kind: Kind,
  ) =>
    host.until(() => {
      const shown = screen.read().state.content;
      if (shown.kind !== kind) throw new Error(`Shows ${JSON.stringify(shown)}, not ${kind}.`);
      return shown as Extract<typeof shown, { readonly kind: Kind }>;
    });
  return { host, screen, content };
};

let onTestEnd = () => {};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  usageSummaryCache.clear();
  server.refreshProviders.mockImplementation(async () => ({ providers: [provider()] }));
});
afterEach(() => {
  onTestEnd();
  onTestEnd = () => {};
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("the Usage tab", () => {
  it("shows each account's limits, what is left of them and when they come back", async () => {
    const { screen, content } = await start("studio");
    expect(screen.read().state).toMatchObject({
      view: "limits",
      ranges: [],
      content: { kind: "loading", label: "Checking provider limits…" },
    });
    const { groups } = await content("limits");
    expect(groups).toHaveLength(1);
    const [panel] = groups[0]!.panels;
    expect(panel).toMatchObject({ title: "Codex", driver: "codex" });
    expect(panel!.windows).toMatchObject([
      { value: "8% left", remaining: 8, level: "low" },
      { value: "60% left", remaining: 60, level: "high", notes: ["Pace unavailable"] },
    ]);
    expect(panel!.windows[0]!.notes.at(-1)).toMatch(/^Resets /u);
  });

  it("says why no machine could answer, and asks again", async () => {
    server.refreshProviders.mockRejectedValueOnce(new Error("The machine is busy."));
    const { host, content } = await start("studio");
    expect(await content("message")).toEqual({
      kind: "message",
      title: "Limits unavailable",
      detail: "The machine is busy.",
      retryLabel: "Try again",
    });
    await host.run("refresh");
    expect((await content("limits")).groups).toHaveLength(1);
    // A person's refresh passes the machine's own caches.
    expect(server.readCliProxyHubs).not.toHaveBeenCalled();
  });

  it("keeps the numbers while it asks again, and answers a pull once every machine did", async () => {
    const { host, screen, content } = await start("studio", "laptop");
    await content("limits");
    await host.until(() => expect(screen.read().state.isRefreshing).toBe(false));

    const answers: Array<(value: unknown) => void> = [];
    server.refreshProviders.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const pull = host.run("refresh");
    let isDone = false;
    void pull.then(() => (isDone = true));
    await host.until(() => expect(screen.read().state.isRefreshing).toBe(true));
    // The pull has its own spinner.
    expect(screen.read().state).toMatchObject({ updating: null, content: { kind: "limits" } });

    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[0]!({ providers: [provider({ displayName: "Codex answered" })] });
    await host.until(() => expect(JSON.stringify(screen.read())).toContain("Codex answered"));
    expect(isDone).toBe(false);
    answers[1]!({ providers: [provider()] });
    await pull;
    await host.until(() => expect(screen.read().state.isRefreshing).toBe(false));
  });

  it("asks for the limits again when they come back into view after a while", async () => {
    const { host, content } = await start("studio");
    await content("limits");
    await host.run("setFocused", { focused: true });
    expect(server.refreshProviders).toHaveBeenCalledTimes(1);

    vi.setSystemTime(START + LIMITS_AUTO_REFRESH_INTERVAL_MS - 1);
    await host.run("setFocused", { focused: false });
    await host.run("setFocused", { focused: true });
    expect(server.refreshProviders).toHaveBeenCalledTimes(1);

    vi.setSystemTime(START + LIMITS_AUTO_REFRESH_INTERVAL_MS);
    emitLifecycle("foreground");
    await vi.waitFor(() => expect(server.refreshProviders).toHaveBeenCalledTimes(2));

    // Out of view it asks nothing.
    await host.run("setFocused", { focused: false });
    vi.setSystemTime(START + 3 * LIMITS_AUTO_REFRESH_INTERVAL_MS);
    emitLifecycle("foreground");
    await host.run("setFocused", { focused: false });
    expect(server.refreshProviders).toHaveBeenCalledTimes(2);
  });

  it("describes what the providers recorded, and narrows it", async () => {
    const { host, screen, content } = await start("studio");
    await host.run("openLink", { tab: "usage" });
    const usage = await content("usage");
    expect(screen.read().state).toMatchObject({ view: "usage", range: "30d" });
    expect(screen.read().state.ranges.map(({ label }) => label)).toEqual([
      "7d",
      "30d",
      "90d",
      "All",
    ]);
    expect(usage.report).toMatchObject({
      cost: {
        value: "$3.00",
        facts: [{ value: "100% of tokens" }, { value: "—" }, { value: "9,000" }],
      },
      chart: { metric: "cost", series: [{ id: "claude" }, { id: "codex" }] },
      breakdown: {
        rows: [
          { title: "Claude Opus 4.1", detail: "Claude", tokens: "4.5K", cost: "$1.50" },
          { title: "GPT 5 Codex", detail: "Codex", tokens: "4.5K", cost: "$1.50" },
        ],
      },
      coverage: { facts: [{ value: "2 included" }, {}, { value: "Live" }, { value: "Complete" }] },
    });
    expect(screen.read().lists.usageDays).toMatchObject([
      { id: "2026-08-09", values: [0, 0] },
      { id: "2026-08-10", label: "Aug 10", values: [1.5, 0], texts: ["$1.50", "$0.00"] },
      { id: "2026-08-11", accessibilityLabel: "Aug 11, Claude $0.00, Codex $1.50" },
    ]);

    await host.run("toggleProvider", { provider: "claude" });
    await host.run("selectChartMetric", { metric: "tokens" });
    await host.run("selectBreakdown", { dimension: "day" });
    await host.until(() =>
      expect(screen.read().state.content).toMatchObject({
        report: {
          cost: { value: "$1.50" },
          chart: { metric: "tokens" },
          breakdown: { rows: [{ title: "Aug 11", detail: "3 responses" }] },
        },
      }),
    );
    // Another view, and back: its filters start over, and it is not asked twice.
    await host.run("selectView", { view: "limits" });
    await host.run("selectView", { view: "usage" });
    await host.until(() =>
      expect(screen.read().state.content).toMatchObject({ report: { cost: { value: "$3.00" } } }),
    );
  });

  it("describes one machine's work, and narrows it", async () => {
    const { host, screen, content } = await start("studio", "laptop");
    await host.run("selectView", { view: "activity" });
    await host.run("selectRange", { range: "7d" });
    const work = await content("activity");
    // One machine at a time: the first connected one.
    expect(screen.read().state).toMatchObject({
      allowsAllMachines: false,
      selectedMachineId: screen.read().state.machines[0]!.id,
    });
    expect(server.getStatistics).toHaveBeenCalledTimes(1);
    expect(work.facts.map(({ label, value }) => [label, value])).toEqual([
      ["Active time", "3h 0m"],
      ["Turns", "5"],
      ["Chats", "2"],
      ["Tool uses", "14"],
      ["Files changed", "6"],
    ]);
    expect(work.rhythm.facts).toMatchObject([
      { value: "2" },
      { label: "Current streak", value: "2d" },
      { value: "Aug 10 · 4" },
    ]);
    expect(work.sourceControl.pullRequests).toMatchObject([{ title: "Add usage", isMerged: true }]);
    const { workDays } = screen.read().lists;
    expect(workDays).toHaveLength(7);
    expect(workDays.map(({ level }) => level)).toEqual([0, 0, 0, 0, 0, 4, 1]);

    await host.run("selectProject", { projectId: "site" });
    await host.run("selectWorkMetric", { metric: "activeMs" });
    await host.until(() =>
      expect(screen.read().state.content).toMatchObject({
        selectedProjectId: "site",
        facts: [{ value: "1h 30m" }, { value: "1" }, {}, {}, {}],
        projectBars: { rows: [{ title: "A site with a long title", share: 1, value: "1h 30m" }] },
      }),
    );
    // Projects are a machine's own.
    const other = screen.read().state.machines[1]!.id;
    await host.run("selectMachine", { machineId: other });
    await host.until(() =>
      expect(screen.read().state).toMatchObject({
        selectedMachineId: other,
        content: { kind: "activity", selectedProjectId: "all" },
      }),
    );
    // Also when the machine in view leaves, and the view goes on with another.
    await host.run("selectMachine", { machineId: null });
    await host.run("selectProject", { projectId: "site" });
    const shown = screen.read().state.selectedMachineId!;
    await host.until(() =>
      expect(screen.read().state.content).toMatchObject({ selectedProjectId: "site" }),
    );
    host.setConnected(shown === STUDIO ? STUDIO : LAPTOP, false);
    await host.until(() => {
      expect(screen.read().state.selectedMachineId).not.toBe(shown);
      expect(screen.read().state.content).toMatchObject({
        selectedProjectId: "all",
        facts: [{ value: "3h 0m" }, { value: "5" }, {}, {}, {}],
      });
    });
  });

  it("spends a banked reset only after it was confirmed", async () => {
    const { host, content } = await start("studio");
    const credits = async () => (await content("limits")).groups[0]!.panels[0]!.resetCredits[0]!;
    await vi.waitFor(async () => expect((await credits()).title).toBe("Banked resets · 2"));
    const { environmentId, instanceId, buttons } = await credits();
    expect(buttons).toEqual([
      { action: "request", label: "Use one reset…", isEnabled: true },
      { action: "load", label: "Refresh resets", isEnabled: true },
    ]);

    await host.run("resetCredits", { environmentId, instanceId, action: "request" });
    await vi.waitFor(async () =>
      expect((await credits()).confirmation).toMatch(
        /^Use one banked reset for me@example.test\?/u,
      ),
    );
    expect(server.consumeCodexResetCredit).not.toHaveBeenCalled();

    await host.run("resetCredits", { environmentId, instanceId, action: "confirm" });
    await vi.waitFor(() => expect(server.consumeCodexResetCredit).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () =>
      expect((await credits()).notes).toContain("Reset redeemed. Account limits refreshed."),
    );
    try {
      await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
      await vi.waitFor(async () =>
        expect((await credits()).notes).toEqual([
          "Keine Angaben zum verfügbaren Guthaben erhalten.",
          "Konto: me@example.test",
          "Limit zurückgesetzt. Kontolimits aktualisiert.",
        ]),
      );
      expect(server.consumeCodexResetCredit).toHaveBeenCalledTimes(1);
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
    }
  });

  it("shows a picked machine's last limits while it is away, and offers no reset", async () => {
    const { host, content } = await start("studio");
    const credits = async () => (await content("limits")).groups[0]!.panels[0]!.resetCredits[0]!;
    await vi.waitFor(async () => expect((await credits()).buttons[0]!.isEnabled).toBe(true));
    await host.run("selectMachine", { machineId: STUDIO });
    // Leaving the app writes down what the machine answered.
    emitLifecycle("background");
    await vi.waitFor(async () =>
      expect(await host.clientCache.getAllAsync("SELECT 1 FROM saved_queries", [])).toHaveLength(1),
    );
    host.setConnected(STUDIO, false);
    await vi.waitFor(async () => {
      const { buttons, notes } = await credits();
      expect(buttons.some(({ isEnabled }) => isEnabled)).toBe(false);
      expect(notes[0]).toBe("Reconnect with account-change permission to use reset credits.");
    });
  });

  it("explains itself without a machine", async () => {
    const { content } = await start();
    expect(await content("message")).toEqual({
      kind: "message",
      title: "No devices yet",
      detail: "Connect a device to see its subscription limits.",
      retryLabel: null,
    });
  });
});

it("relabels open views and chart days without changing numbers or asking again", async () => {
  const { host, screen, content } = await start("studio");
  await content("limits");
  try {
    await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
    await host.until(() => expect(screen.read().state.title).toBe("Nutzung"));
    expect(screen.read().state.views.map(({ label }) => label)).toEqual([
      "Limits",
      "Nutzung",
      "Aktivität",
    ]);
    expect((await content("limits")).groups[0]!.panels[0]!.windows).toMatchObject([
      { remaining: 8, value: expect.stringMatching(/^8\s*% übrig$/u) },
      { remaining: 60, notes: ["Verbrauchstempo nicht verfügbar"] },
    ]);
    expect(server.refreshProviders).toHaveBeenCalledTimes(1);
    await host.run("selectView", { view: "usage" });
    const report = (await content("usage")).report!;
    expect(report.cost.value).toMatch(/^3,00\s*\$/u);
    expect(report.cost.facts[2]?.value).toBe("9.000");
    expect(report.chart.dayLabel).toBe("Tag");
    expect(screen.read().lists.usageDays[1]).toMatchObject({
      id: "2026-08-10",
      label: expect.stringMatching(/^10\. Aug/u),
      values: [1.5, 0],
    });
    expect(screen.read().state.ranges[1]?.accessibilityLabel).toBe("Letzte 30 Tage");
    await i18n.select(resolveLocaleSelection("en", []));
    await host.until(() =>
      expect(screen.read().state.content).toMatchObject({ report: { cost: { value: "$3.00" } } }),
    );
    expect(server.getUsageSummary).toHaveBeenCalledTimes(1);
    await host.run("selectView", { view: "activity" });
    await content("activity");
    await i18n.select(resolveLocaleSelection("de", []));
    await host.until(() =>
      expect(screen.read().lists.workDays.at(-1)?.changesLabel).toContain("hinzugefügt"),
    );
    expect((await content("activity")).projectLabel).toBe("Projekt");
    expect(server.getStatistics).toHaveBeenCalledTimes(1);
  } finally {
    await i18n.select(resolveLocaleSelection("en", []));
  }
});
