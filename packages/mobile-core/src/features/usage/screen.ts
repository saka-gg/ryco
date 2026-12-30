import { i18n } from "@ryco/client-runtime/i18n";
import type { MergedUsageSummary } from "@ryco/client-runtime/usage";
import type { StatisticsSnapshot } from "@ryco/contracts";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { buildMachinePickerModel } from "../chats/model/machinePickerModel.ts";
import { machineFactsSource, type MachineFactsOf } from "../chats/sources.ts";
import type { usageContract } from "./contract.ts";
import {
  describeRecordedUsage,
  usageBreakdowns,
  usageMetrics,
  usageChartDay,
  type RecordedUsageChoices,
} from "./model/recordedUsagePresentation.ts";
import { describeResetCredits } from "./model/resetCreditsPresentation.ts";
import {
  failedUsageState,
  usageRanges,
  usageViews,
  usageContentState,
  usageMachinePick,
  usageViewHasRange,
} from "./model/usageTabModel.ts";
import {
  describeWorkActivity,
  HEATMAP_OPACITIES,
  workMetrics,
  type WorkActivityChoices,
} from "./model/workActivityPresentation.ts";
import type { ShownResetCredits } from "./resetCredits.ts";
import type { UsageSession } from "./session.ts";
import { usageText, type UsageText } from "./texts.ts";

type ScreenTopic = (typeof usageContract)["topics"]["screen"];
type ScreenValue = TopicValue<ScreenTopic>;
type Shown = ReturnType<UsageSession["read"]>;
/** What fills the screen below the switches. */
interface Body {
  readonly content: ScreenValue["state"]["content"];
  readonly usageDays: ScreenValue["lists"]["usageDays"];
  readonly workDays: ScreenValue["lists"]["workDays"];
}

const NO_DAYS = { usageDays: [], workDays: [] } as const satisfies Omit<Body, "content">;
const choicesOf = <Id extends string>(
  options: ReadonlyArray<{ readonly value: Id; readonly label: string }>,
) => options.map(({ value, label }) => ({ id: value, label }));
const factsOf = (
  facts: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly detail?: string | null;
  }>,
) => facts.map(({ label, value, detail = null }) => ({ label, value, detail }));

function writeLimits(
  limits: NonNullable<Shown["limits"]>,
  creditsOf: UsageSession["resetCredits"]["of"],
  states: ReadonlyMap<string, ShownResetCredits>,
  text: UsageText,
): Body["content"] {
  const { t, stats } = text;
  return {
    kind: "limits",
    intro: limits.intro,
    notices: limits.notices.map(({ key, title, message }) => ({ id: key, title, text: message })),
    empty: limits.empty,
    groups: limits.groups.map((group) => ({
      id: group.id,
      label: group.label,
      pooled:
        group.pooled.length > 0
          ? { title: t("limits.pooled"), windows: group.pooled, note: stats("limits.pool.title") }
          : null,
      panels: group.panels.map((panel) => ({
        ...panel,
        credits:
          panel.credits === null
            ? null
            : { label: t("limits.credits"), value: panel.credits, detail: null },
        resetCredits: panel.resetCredits.map((place) => {
          const { allowed, state } = creditsOf(states, place) ?? {
            allowed: false,
            state: { phase: "idle" as const },
          };
          return {
            id: `${place.environmentId}\n${place.instanceId}`,
            environmentId: place.environmentId,
            instanceId: place.instanceId,
            heading: place.heading,
            ...describeResetCredits(state, allowed, text),
          };
        }),
      })),
      notes: group.notes,
    })),
    notes: limits.notes,
  };
}

function writeRecordedUsage(
  summary: MergedUsageSummary,
  choices: RecordedUsageChoices,
  text: UsageText,
): Body {
  const { t, stats } = text;
  const usage = describeRecordedUsage(summary, choices, text);
  const { chart, cost } = usage;
  return {
    ...NO_DAYS,
    content: {
      kind: "usage",
      intro: usage.intro,
      providers: usage.providers,
      issues: usage.issues,
      imports: usage.imports,
      empty: usage.empty,
      report:
        usage.empty === null
          ? {
              cost: {
                ...cost,
                facts: factsOf(cost.facts),
                byType:
                  cost.byType === null
                    ? null
                    : {
                        ...cost.byType,
                        speedPremium: cost.byType.speedPremium
                          ? { ...cost.byType.speedPremium, detail: null }
                          : null,
                      },
              },
              chart: {
                ...chart,
                dayLabel: t("metric.day"),
                amountLabel: t("metric.amount"),
                providerLabel: t("metric.provider"),
                metric: choices.metric,
                metricsLabel: t("metric.usage"),
                metrics: choicesOf(usageMetrics(text)),
              },
              metrics: usage.metrics,
              breakdown: {
                title: stats("usage.breakdown"),
                dimension: choices.breakdown,
                dimensions: choicesOf(usageBreakdowns(text)),
                rows: usage.breakdown,
              },
              coverage: { title: stats("usage.coverage.title"), facts: usage.coverage },
            }
          : null,
    },
    usageDays: usage.empty
      ? []
      : usage.points.map((point) => {
          const { label, values, texts, spoken } = usageChartDay(
            point,
            choices.metric,
            chart.series,
            text,
          );
          return { id: point.date, label, values, texts, accessibilityLabel: spoken };
        }),
  };
}

function writeWork(
  snapshot: StatisticsSnapshot,
  range: Shown["range"],
  choices: WorkActivityChoices,
  text: UsageText,
): Body {
  const { t, stats } = text;
  const work = describeWorkActivity(snapshot, range, choices, text);
  const known = (options: typeof work.projectChoices, value: string) =>
    options.some((option) => option.value === value) ? value : options[0]!.value;
  return {
    ...NO_DAYS,
    content: {
      kind: "activity",
      projectLabel: t("work.project"),
      projects: choicesOf(work.projectChoices),
      selectedProjectId: known(work.projectChoices, choices.projectId),
      modelLabel: t("metric.model"),
      models: choicesOf(work.modelChoices),
      selectedModelId: known(work.modelChoices, choices.modelKey),
      intro: work.intro,
      facts: work.facts,
      rhythm: {
        ...work.rhythm,
        title: stats("activity.rhythm"),
        metric: choices.metric,
        metrics: choicesOf(workMetrics(text)),
        opacities: HEATMAP_OPACITIES,
        less: t("work.less"),
        more: t("work.more"),
        facts: factsOf(work.rhythm.facts),
      },
      projectBars: {
        title: stats("activity.projects"),
        empty: work.noProjects,
        rows: work.projects.map(({ id, title, value, share, color }) => ({
          id,
          title,
          value,
          share,
          color,
        })),
      },
      changes: {
        ...work.changes,
        dayLabel: t("metric.day"),
        linesLabel: t("metric.lines"),
        title: stats("activity.codeChanges"),
        facts: factsOf(work.changes.facts),
        addedLabel: stats("activity.added"),
        removedLabel: stats("activity.removed"),
      },
      sourceControl: {
        ...work.sourceControl,
        title: stats("activity.sourceControl"),
        facts: factsOf(work.sourceControl.facts),
      },
    },
    workDays: work.days.map(({ date, ...day }) => ({ id: date, ...day })),
  };
}

/** The Usage tab: limits, recorded usage or work activity of the machines it was narrowed to. */
export function createUsageScreen(
  core: PhoneCore,
  session: UsageSession,
): TopicSource<ScreenTopic> {
  const facts = machineFactsSource(core);
  const pickerOf = derived(
    (input: {
      readonly environments: Shown["environments"];
      readonly scope: Shown["scope"];
      readonly view: Shown["view"];
      readonly factsOf: MachineFactsOf;
      readonly text: UsageText;
    }) => {
      const pick = usageMachinePick(input.scope, input.view);
      const model = buildMachinePickerModel({
        environments: input.environments,
        selected: pick.selected,
        allowAll: pick.allowAll,
        factsOf: input.factsOf,
        now: Date.now(),
      });
      const { t, format } = input.text;
      const online = model.rows.filter((row) => row.tone !== "offline").length;
      return {
        machines: model.rows.map((row, index) => {
          const { kind, reach, lastSeenAt } = input.factsOf(row.environmentId, row.label);
          const via = t(`machine.${reach}`);
          const readOnly = input.environments[index]?.connectionState === "read-only";
          const status =
            row.tone === "connected"
              ? t(readOnly ? "machine.readOnly" : "machine.connected")
              : t(`machine.${row.tone}`);
          const detail =
            row.tone === "offline"
              ? lastSeenAt === null
                ? status
                : t("machine.last", { when: format.relativeTime(lastSeenAt, Date.now()) })
              : row.tone === "connecting"
                ? t("machine.reachConnecting", { via })
                : readOnly
                  ? t("machine.reachView", { via })
                  : via;
          return { id: row.environmentId, label: row.label, kind, tone: row.tone, status, detail };
        }),
        selectedMachineId: model.rows.find((row) => row.selected)?.environmentId ?? null,
        allowsAllMachines: pick.allowAll,
        machinesStatus: t("machine.online", { count: online }),
        machinesDetail: t("machine.count", { online, total: model.rows.length }),
      };
    },
  );
  const usageBody = derived(
    (input: {
      readonly summary: MergedUsageSummary;
      readonly choices: RecordedUsageChoices;
      readonly text: UsageText;
    }) => writeRecordedUsage(input.summary, input.choices, input.text),
  );
  const workBody = derived(
    (input: {
      readonly snapshot: StatisticsSnapshot;
      readonly range: Shown["range"];
      readonly choices: WorkActivityChoices;
      readonly text: UsageText;
    }) => writeWork(input.snapshot, input.range, input.choices, input.text),
  );

  /** What the view has to show, or null while it has nothing. */
  const bodyOf = ({ view, range, answers, limits }: Shown, text: UsageText): Body | null => {
    if (view === "limits") {
      const { resetCredits } = session;
      return limits === null
        ? null
        : { ...NO_DAYS, content: writeLimits(limits, resetCredits.of, resetCredits.read(), text) };
    }
    if (view === "usage") {
      return answers.usage === null
        ? null
        : usageBody({ summary: answers.usage, choices: session.usageChoices(), text });
    }
    const snapshot = answers.nodes.find((node) => node.activity !== undefined)?.activity;
    return snapshot === undefined
      ? null
      : workBody({ snapshot, range, choices: session.workChoices(), text });
  };

  return {
    read: () => {
      const shown = session.read();
      const { view, range, environments, scope, answers } = shown;
      const text = usageText();
      const { t, stats } = text;
      const body = bodyOf(shown, text);
      const state = usageContentState(
        {
          view,
          environmentCount: environments.length,
          scopedCount: scope.scoped.length,
          loading: answers.loading,
          hasContent: body !== null,
          nodes: answers.nodes.map(({ environment, error, errorKey }) => ({
            environmentId: environment.environmentId,
            label: environment.label,
            error: errorKey ? t(errorKey) : error,
          })),
        },
        text,
      );
      const content = (): Body["content"] => {
        if (state.kind === "loading") return { kind: "loading", label: state.label };
        if (state.kind === "failed") {
          return {
            kind: "message",
            ...failedUsageState(view, state.notices, text),
            retryLabel: stats("common.tryAgain"),
          };
        }
        if (state.kind === "ready" && body !== null) return body.content;
        const { title, detail } = state.kind === "ready" ? { title: "", detail: "" } : state;
        return { kind: "message", title, detail, retryLabel: null };
      };
      const isReady = state.kind === "ready";
      return {
        state: {
          title: t("view.usage"),
          ...pickerOf({ environments, scope, view, factsOf: facts.read(), text }),
          machinesTitle: t("tab.machines"),
          view,
          views: choicesOf(usageViews(text)),
          range,
          rangesLabel: t("range.label"),
          ranges: usageViewHasRange(view)
            ? usageRanges(text).map(({ value, label, accessibilityLabel }) => ({
                id: value,
                label,
                accessibilityLabel,
              }))
            : [],
          isRefreshing: answers.refreshing,
          updating: answers.refreshing && !shown.isPulled ? t("tab.updating") : null,
          notices: isReady
            ? state.notices.map(({ key, label, message }) => ({
                id: key,
                title: label,
                text: message,
              }))
            : [],
          content: content(),
        },
        lists: {
          usageDays: (isReady && body?.usageDays) || [],
          workDays: (isReady && body?.workDays) || [],
        },
      };
    },
    subscribe: (onChange) =>
      subscribeAll([session.subscribe, facts.subscribe, i18n.subscribe], onChange),
  };
}
