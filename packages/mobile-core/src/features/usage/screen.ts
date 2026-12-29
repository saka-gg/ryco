import type { MergedUsageSummary } from "@ryco/client-runtime/usage";
import type { StatisticsSnapshot } from "@ryco/contracts";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { buildMachinePickerModel } from "../chats/model/machinePickerModel.ts";
import { machineFactsSource, type MachineFactsOf } from "../chats/sources.ts";
import type { usageContract } from "./contract.ts";
import {
  LIMIT_CREDITS_LABEL,
  POOLED_LIMITS_NOTE,
  POOLED_LIMITS_TITLE,
} from "./model/limitsPresentation.ts";
import {
  describeRecordedUsage,
  USAGE_BREAKDOWN_OPTIONS,
  USAGE_METRIC_OPTIONS,
  usageChartDay,
  type RecordedUsageChoices,
} from "./model/recordedUsagePresentation.ts";
import { describeResetCredits } from "./model/resetCreditsPresentation.ts";
import {
  failedUsageState,
  RETRY_USAGE_LABEL,
  UPDATING_USAGE_LABEL,
  USAGE_MACHINES_TITLE,
  USAGE_RANGE_OPTIONS,
  USAGE_VIEW_OPTIONS,
  usageContentState,
  usageMachinePick,
  usageViewHasRange,
} from "./model/usageTabModel.ts";
import {
  describeWorkActivity,
  HEATMAP_OPACITIES,
  WORK_ACTIVITY_METRIC_OPTIONS,
  type WorkActivityChoices,
} from "./model/workActivityPresentation.ts";
import type { ShownResetCredits } from "./resetCredits.ts";
import type { UsageSession } from "./session.ts";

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
): Body["content"] {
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
          ? { title: POOLED_LIMITS_TITLE, windows: group.pooled, note: POOLED_LIMITS_NOTE }
          : null,
      panels: group.panels.map((panel) => ({
        ...panel,
        credits:
          panel.credits === null
            ? null
            : { label: LIMIT_CREDITS_LABEL, value: panel.credits, detail: null },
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
            ...describeResetCredits(state, allowed),
          };
        }),
      })),
      notes: group.notes,
    })),
    notes: limits.notes,
  };
}

function writeRecordedUsage(summary: MergedUsageSummary, choices: RecordedUsageChoices): Body {
  const usage = describeRecordedUsage(summary, choices);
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
                metric: choices.metric,
                metricsLabel: "Usage metric",
                metrics: choicesOf(USAGE_METRIC_OPTIONS),
              },
              metrics: usage.metrics,
              breakdown: {
                title: "Breakdown",
                dimension: choices.breakdown,
                dimensions: choicesOf(USAGE_BREAKDOWN_OPTIONS),
                rows: usage.breakdown,
              },
              coverage: { title: "Coverage & estimates", facts: usage.coverage },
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
          );
          return { id: point.date, label, values, texts, accessibilityLabel: spoken };
        }),
  };
}

function writeWork(
  snapshot: StatisticsSnapshot,
  range: Shown["range"],
  choices: WorkActivityChoices,
): Body {
  const work = describeWorkActivity(snapshot, range, choices);
  const known = (options: typeof work.projectChoices, value: string) =>
    options.some((option) => option.value === value) ? value : options[0]!.value;
  return {
    ...NO_DAYS,
    content: {
      kind: "activity",
      projectLabel: "Project",
      projects: choicesOf(work.projectChoices),
      selectedProjectId: known(work.projectChoices, choices.projectId),
      modelLabel: "Model",
      models: choicesOf(work.modelChoices),
      selectedModelId: known(work.modelChoices, choices.modelKey),
      intro: work.intro,
      facts: work.facts,
      rhythm: {
        ...work.rhythm,
        title: "Activity rhythm",
        metric: choices.metric,
        metrics: choicesOf(WORK_ACTIVITY_METRIC_OPTIONS),
        opacities: HEATMAP_OPACITIES,
        less: "Less",
        more: "More",
        facts: factsOf(work.rhythm.facts),
      },
      projectBars: {
        title: "Projects",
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
        title: "Code changes",
        facts: factsOf(work.changes.facts),
        addedLabel: "Added",
        removedLabel: "Removed",
      },
      sourceControl: {
        ...work.sourceControl,
        title: "Source control · all time",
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
    }) => {
      const pick = usageMachinePick(input.scope, input.view);
      const model = buildMachinePickerModel({
        environments: input.environments,
        selected: pick.selected,
        allowAll: pick.allowAll,
        factsOf: input.factsOf,
        now: Date.now(),
      });
      return {
        machines: model.rows.map((row) => ({
          id: row.environmentId,
          label: row.label,
          kind: input.factsOf(row.environmentId, row.label).kind,
          tone: row.tone,
          status: row.status,
          detail: row.detail,
        })),
        selectedMachineId: model.rows.find((row) => row.selected)?.environmentId ?? null,
        allowsAllMachines: pick.allowAll,
        machinesStatus: model.allStatus,
        machinesDetail: model.allDetail,
      };
    },
  );
  const usageBody = derived(
    (input: { readonly summary: MergedUsageSummary; readonly choices: RecordedUsageChoices }) =>
      writeRecordedUsage(input.summary, input.choices),
  );
  const workBody = derived(
    (input: {
      readonly snapshot: StatisticsSnapshot;
      readonly range: Shown["range"];
      readonly choices: WorkActivityChoices;
    }) => writeWork(input.snapshot, input.range, input.choices),
  );

  /** What the view has to show, or null while it has nothing. */
  const bodyOf = ({ view, range, answers, limits }: Shown): Body | null => {
    if (view === "limits") {
      const { resetCredits } = session;
      return limits === null
        ? null
        : { ...NO_DAYS, content: writeLimits(limits, resetCredits.of, resetCredits.read()) };
    }
    if (view === "usage") {
      return answers.usage === null
        ? null
        : usageBody({ summary: answers.usage, choices: session.usageChoices() });
    }
    const snapshot = answers.nodes.find((node) => node.activity !== undefined)?.activity;
    return snapshot === undefined
      ? null
      : workBody({ snapshot, range, choices: session.workChoices() });
  };

  return {
    read: () => {
      const shown = session.read();
      const { view, range, environments, scope, answers } = shown;
      const body = bodyOf(shown);
      const state = usageContentState({
        view,
        environmentCount: environments.length,
        scopedCount: scope.scoped.length,
        loading: answers.loading,
        hasContent: body !== null,
        nodes: answers.nodes.map(({ environment, error }) => ({
          environmentId: environment.environmentId,
          label: environment.label,
          error,
        })),
      });
      const content = (): Body["content"] => {
        if (state.kind === "loading") return { kind: "loading", label: state.label };
        if (state.kind === "failed") {
          return {
            kind: "message",
            ...failedUsageState(view, state.notices),
            retryLabel: RETRY_USAGE_LABEL,
          };
        }
        if (state.kind === "ready" && body !== null) return body.content;
        const { title, detail } = state.kind === "ready" ? { title: "", detail: "" } : state;
        return { kind: "message", title, detail, retryLabel: null };
      };
      const isReady = state.kind === "ready";
      return {
        state: {
          ...pickerOf({ environments, scope, view, factsOf: facts.read() }),
          machinesTitle: USAGE_MACHINES_TITLE,
          view,
          views: choicesOf(USAGE_VIEW_OPTIONS),
          range,
          rangesLabel: "Date range",
          ranges: usageViewHasRange(view)
            ? USAGE_RANGE_OPTIONS.map(({ value, label, accessibilityLabel }) => ({
                id: value,
                label,
                accessibilityLabel,
              }))
            : [],
          isRefreshing: answers.refreshing,
          updating: answers.refreshing && !shown.isPulled ? UPDATING_USAGE_LABEL : null,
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
    subscribe: (onChange) => subscribeAll([session.subscribe, facts.subscribe], onChange),
  };
}
