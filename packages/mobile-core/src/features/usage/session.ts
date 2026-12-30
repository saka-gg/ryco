import type { StatRange } from "@ryco/client-runtime/usage";

import { createCell, createShared, derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import { canChangeNodeSettings } from "../settings/model/nodeSettingsTargets.ts";
import { cliProxyHubReads } from "./cliProxyHubReads.ts";
import { describeProviderLimits, nextLimitResetDelay } from "./model/limitsPresentation.ts";
import {
  deriveProviderLimitsView,
  providerLimitsNodes,
  type ProviderLimitsNode,
} from "./model/providerLimitsModel.ts";
import {
  DEFAULT_RECORDED_USAGE_CHOICES,
  type RecordedUsageChoices,
} from "./model/recordedUsagePresentation.ts";
import {
  ALL_DEVICES,
  DEFAULT_USAGE_RANGE,
  DEFAULT_USAGE_VIEW,
  limitsFocusRefresh,
  scopeUsageEnvironments,
  type UsageView,
} from "./model/usageTabModel.ts";
import {
  DEFAULT_WORK_ACTIVITY_CHOICES,
  type WorkActivityChoices,
} from "./model/workActivityPresentation.ts";
import { createResetCredits } from "./resetCredits.ts";
import {
  createNodeStatisticsLoader,
  createStatisticsData,
  deriveStatisticsView,
  type NodeStatistics,
  type StatisticsData,
} from "./statisticsLoader.ts";
import { usageText, type UsageText } from "./texts.ts";

interface UsageChoice {
  readonly view: UsageView;
  readonly range: StatRange;
  /** An environment id, or `ALL_DEVICES`. */
  readonly device: string;
}

/**
 * What the Usage tab shows and what its machines answered. It outlives the subscription, so the
 * tab looks as it was left; machines are asked only while it has one.
 */
export function createUsageSession(core: PhoneCore) {
  const { machines, clientOf } = core.settings;
  const choice = createCell<UsageChoice>({
    view: DEFAULT_USAGE_VIEW,
    range: DEFAULT_USAGE_RANGE,
    device: ALL_DEVICES,
  });
  const usageChoices = createCell(DEFAULT_RECORDED_USAGE_CHOICES);
  const workChoices = createCell(DEFAULT_WORK_ACTIVITY_CHOICES);
  const data = createStatisticsData(
    createNodeStatisticsLoader({
      readClient: clientOf,
      hubReads: cliProxyHubReads(core),
    }),
  );
  const resetCredits = createResetCredits(core, { onRefreshed: data.refresh });
  /** The pull's spinner stays until every machine answered the refresh it started. */
  const pulled = createCell(false);
  /** The time the limits are judged against. */
  const clock = createCell(Date.now());

  const scopeOf = derived(
    (input: {
      readonly environments: ReadonlyArray<InboxEnvironment>;
      readonly device: string;
      readonly view: UsageView;
    }) => scopeUsageEnvironments(input.environments, input.device, input.view),
  );
  const answersOf = derived(
    (
      input: StatisticsData &
        Omit<UsageChoice, "device"> & { readonly asked: ReadonlyArray<InboxEnvironment> },
    ) =>
      deriveStatisticsView(
        input.asked,
        input.answers,
        input.view,
        input.range,
        input.revision,
        input.saved,
      ),
  );
  const limitNodesOf = derived((input: { readonly nodes: ReadonlyArray<NodeStatistics> }) =>
    providerLimitsNodes(input.nodes),
  );
  const limitsOf = derived(
    (input: {
      readonly nodes: ReadonlyArray<ProviderLimitsNode>;
      readonly now: number;
      readonly text: UsageText;
    }) => {
      const view = deriveProviderLimitsView(input.nodes, input.now, input.text);
      return {
        windows: view.windows,
        ...describeProviderLimits(view, input.nodes.length, input.now, input.text),
      };
    },
  );

  const read = () => {
    const { view, range, device } = choice.read();
    const environments = machines.read().nodes;
    const scope = scopeOf({ environments, device, view });
    const answers = answersOf({ ...data.read(), asked: scope.scoped, view, range });
    const limitNodes = limitNodesOf({ nodes: answers.nodes });
    return {
      view,
      range,
      environments,
      scope,
      answers,
      limitNodes,
      limits:
        view === "limits" && limitNodes.length > 0
          ? limitsOf({ nodes: limitNodes, now: clock.read(), text: usageText() })
          : null,
      isPulled: pulled.read(),
    };
  };

  // Coming back to Limits, see `limitsFocusRefresh`.
  let isFocused = false;
  let limitsAskedAt: number | null = null;
  const isLimitsInView = () => isFocused && choice.read().view === "limits";
  const checkLimits = () => {
    const now = Date.now();
    const next = limitsFocusRefresh(limitsAskedAt, now);
    if (next === "skip") return;
    limitsAskedAt = now;
    if (next === "reload") data.reload();
  };
  /** Runs a change, and what bringing Limits into view asks for. */
  const checkingLimits = (change: () => void) => {
    const wasInView = isLimitsInView();
    change();
    if (!wasInView && isLimitsInView()) checkLimits();
  };

  /** The machine whose work is filtered; away, it keeps its filters. */
  let workedOn: string | undefined;
  /** Projects and models are a machine's own. */
  const followWorkDevice = () => {
    const device = read().scope.activityDevice?.environmentId;
    if (device === undefined || device === workedOn) return;
    if (workedOn !== undefined) workChoices.write(DEFAULT_WORK_ACTIVITY_CHOICES);
    workedOn = device;
  };

  let judgedNodes: ReadonlyArray<ProviderLimitsNode> = [];
  let stopTimer = () => {};
  /** Asks the machines in view, and follows what they answered. */
  const follow = () => {
    const { view, range } = choice.read();
    followWorkDevice();
    data.ask(read().scope.scoped, view, range);
    let now = read();
    if (now.isPulled && !now.answers.loading) pulled.write(false);
    // Read the clock again as soon as a snapshot changes, so a live push never looks future-dated
    // to pace and a hub's cooldown is judged against the time it answered.
    if (view === "limits" && now.limitNodes !== judgedNodes) {
      judgedNodes = now.limitNodes;
      clock.write(Date.now());
      now = read();
    }
    const { limits, environments } = now;
    resetCredits.show(
      limits?.groups.flatMap((group) => group.panels.flatMap((panel) => panel.resetCredits)) ?? [],
      (environmentId) =>
        environments.some(
          (environment) =>
            environment.environmentId === environmentId && canChangeNodeSettings(environment),
        ),
    );
    // One wakeup at the next reset, plus coming back to the app. No provider polling.
    stopTimer();
    const delay =
      limits === null ? null : nextLimitResetDelay(limits.windows, clock.read(), Date.now());
    if (delay === null) return;
    const timer = setTimeout(() => clock.write(Date.now()), delay);
    stopTimer = () => clearTimeout(timer);
  };

  const subscribe = createShared((changed: () => void) => {
    let isFollowing = false;
    // What it follows writes to the cells it listens to.
    const followAndTell = () => {
      if (!isFollowing) {
        isFollowing = true;
        try {
          follow();
        } finally {
          isFollowing = false;
        }
      }
      changed();
    };
    const stop = subscribeAll(
      [
        machines.subscribe,
        choice.subscribe,
        usageChoices.subscribe,
        workChoices.subscribe,
        data.subscribe,
        resetCredits.subscribe,
        pulled.subscribe,
        clock.subscribe,
        (listener) =>
          core.platform.appLifecycle.subscribe((event) => {
            if (event !== "foreground") return;
            if (isLimitsInView()) checkLimits();
            clock.write(Date.now());
            listener();
          }),
      ],
      followAndTell,
    );
    followAndTell();
    return () => {
      stop();
      stopTimer();
      resetCredits.show([], () => false);
    };
  });

  return {
    read,
    subscribe,
    usageChoices: usageChoices.read,
    workChoices: workChoices.read,
    resetCredits,
    select: (change: Partial<UsageChoice>) => {
      const before = choice.read();
      const next = { ...before, ...change };
      if (next.view === before.view && next.range === before.range) return;
      // Another view starts from its own filters.
      if (next.view !== before.view) {
        usageChoices.write(DEFAULT_RECORDED_USAGE_CHOICES);
        workChoices.write(DEFAULT_WORK_ACTIVITY_CHOICES);
      }
      checkingLimits(() => choice.write(next));
    },
    selectMachine: (machineId: string | null) => {
      choice.write({ ...choice.read(), device: machineId ?? ALL_DEVICES });
    },
    setFocused: (focused: boolean) => checkingLimits(() => (isFocused = focused)),
    narrowUsage: (change: (choices: RecordedUsageChoices) => Partial<RecordedUsageChoices>) =>
      usageChoices.write({ ...usageChoices.read(), ...change(usageChoices.read()) }),
    narrowWork: (change: Partial<WorkActivityChoices>) =>
      workChoices.write({ ...workChoices.read(), ...change }),
    /** Asks every machine in view again, past the caches, until they answered. */
    refresh: (signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        if (choice.read().view === "limits") limitsAskedAt = Date.now();
        data.refresh();
        // Only now do the answers wait for something.
        pulled.write(true);
        const settle = () => {
          if (pulled.read() && !signal.aborted) return;
          stop();
          signal.removeEventListener("abort", settle);
          resolve();
        };
        const stop = pulled.subscribe(settle);
        signal.addEventListener("abort", settle);
        settle();
      }),
  };
}

export type UsageSession = ReturnType<typeof createUsageSession>;
