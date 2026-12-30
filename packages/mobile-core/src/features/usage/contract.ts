import { ENVIRONMENT_MACHINE_KINDS } from "@ryco/contracts/environment";
import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const View = Schema.Literals(["limits", "usage", "activity"]).annotate({ identifier: "View" });
const Range = Schema.Literals(["7d", "30d", "90d", "all"]).annotate({ identifier: "Range" });
const Provider = Schema.Literals(["claude", "codex", "cursor", "opencode"]).annotate({
  identifier: "Provider",
});
const ChartMetric = Schema.Literals(["cost", "tokens"]).annotate({ identifier: "ChartMetric" });
const Breakdown = Schema.Literals(["model", "day"]).annotate({ identifier: "Breakdown" });
const WorkMetric = Schema.Literals(["turns", "activeMs", "files"]).annotate({
  identifier: "WorkMetric",
});

const Machine = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(ENVIRONMENT_MACHINE_KINDS).annotate({ identifier: "MachineKind" }),
  tone: Schema.Literals(["connected", "connecting", "offline"]).annotate({
    identifier: "MachineTone",
  }),
  status: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "Machine" });

/** Something said about a machine, a hub or a source. */
const Notice = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  text: Schema.String,
}).annotate({ identifier: "Notice" });

const Fact = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  detail: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Fact" });

const Line = Schema.Struct({ id: Schema.String, text: Schema.String }).annotate({
  identifier: "Line",
});

const Choice = Schema.Struct({ id: Schema.String, label: Schema.String }).annotate({
  identifier: "Choice",
});

// Limits.

const LimitWindow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  value: Schema.String,
  /** Percent left, from 0 to 100; null when the provider did not say. */
  remaining: Schema.NullOr(Schema.Number),
  level: Schema.Literals(["low", "medium", "high"]).annotate({ identifier: "LimitLevel" }),
  notes: Schema.Array(Schema.String),
}).annotate({ identifier: "LimitWindow" });

/** A Codex account's banked resets, for `resetCredits` with its machine and instance. */
const ResetCredits = Schema.Struct({
  id: Schema.String,
  environmentId: Schema.String,
  instanceId: Schema.String,
  heading: Schema.NullOr(Schema.String),
  title: Schema.String,
  notes: Schema.Array(Schema.String),
  /** The question its buttons answer. */
  confirmation: Schema.NullOr(Schema.String),
  buttons: Schema.Array(
    Schema.Struct({
      action: Schema.Literals(["request", "confirm", "cancel", "load"]).annotate({
        identifier: "ResetAction",
      }),
      label: Schema.String,
      isEnabled: Schema.Boolean,
    }).annotate({ identifier: "ResetButton" }),
  ),
}).annotate({ identifier: "ResetCredits" });

const LimitsPanel = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** The provider whose icon it has. */
  driver: Schema.String,
  detail: Schema.String,
  checked: Schema.String,
  resetCredits: Schema.Array(ResetCredits),
  windows: Schema.Array(LimitWindow),
  notes: Schema.Array(Schema.String),
  credits: Schema.NullOr(Fact),
  reached: Schema.NullOr(Schema.String),
}).annotate({ identifier: "LimitsPanel" });

const Limits = Schema.Struct({
  kind: Schema.Literal("limits"),
  intro: Schema.String,
  notices: Schema.Array(Notice),
  empty: Schema.NullOr(Schema.String),
  groups: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      /** Several hub accounts averaged; null when there is nothing to average. */
      pooled: Schema.NullOr(
        Schema.Struct({
          title: Schema.String,
          windows: Schema.Array(
            Schema.Struct({
              id: Schema.String,
              label: Schema.String,
              value: Schema.String,
              reset: Schema.NullOr(Schema.String),
            }).annotate({ identifier: "PooledWindow" }),
          ),
          note: Schema.String,
        }).annotate({ identifier: "PooledLimits" }),
      ),
      panels: Schema.Array(LimitsPanel),
      notes: Schema.Array(Schema.String),
    }).annotate({ identifier: "LimitsGroup" }),
  ),
  notes: Schema.Array(Schema.String),
});

// Charts: their days are rows of the topic's lists.

const Tick = Schema.Struct({ value: Schema.Number, label: Schema.String }).annotate({
  identifier: "ChartTick",
});
const DateMark = Schema.Struct({ index: Schema.Int, label: Schema.String }).annotate({
  identifier: "ChartDate",
});

const Recorded = Schema.Struct({
  kind: Schema.Literal("usage"),
  intro: Schema.String,
  providers: Schema.Array(
    Schema.Struct({
      id: Provider,
      label: Schema.String,
      color: Schema.String,
      isShown: Schema.Boolean,
    }).annotate({ identifier: "ProviderChoice" }),
  ),
  issues: Schema.Array(Line),
  imports: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      note: Schema.String,
      totals: Schema.Array(Schema.String),
      rows: Schema.Array(
        Schema.Struct({ id: Schema.String, label: Schema.String, value: Schema.String }).annotate({
          identifier: "ImportRow",
        }),
      ),
      paging: Schema.NullOr(
        Schema.Struct({
          label: Schema.String,
          previousLabel: Schema.String,
          previous: Schema.NullOr(Schema.Int),
          nextLabel: Schema.String,
          next: Schema.NullOr(Schema.Int),
        }).annotate({ identifier: "Paging" }),
      ),
    }).annotate({ identifier: "Imports" }),
  ),
  /** Nothing matched the filters. */
  empty: Schema.NullOr(
    Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
      identifier: "EmptyRange",
    }),
  ),
  /** Everything below the filters; null when nothing matched them. */
  report: Schema.NullOr(
    Schema.Struct({
      cost: Schema.Struct({
        title: Schema.String,
        value: Schema.String,
        note: Schema.String,
        facts: Schema.Array(Fact),
        byType: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            shares: Schema.Array(
              Schema.Struct({
                id: Schema.String,
                label: Schema.String,
                color: Schema.String,
                /** From 0 to 1; together they fill the bar. */
                share: Schema.Number,
                cost: Schema.String,
                percent: Schema.String,
              }).annotate({ identifier: "CostShare" }),
            ),
            speedPremium: Schema.NullOr(Fact),
            note: Schema.NullOr(Schema.String),
          }).annotate({ identifier: "CostByType" }),
        ),
      }).annotate({ identifier: "Cost" }),
      chart: Schema.Struct({
        dayLabel: Schema.String,
        amountLabel: Schema.String,
        providerLabel: Schema.String,
        title: Schema.String,
        detail: Schema.String,
        metric: ChartMetric,
        metricsLabel: Schema.String,
        metrics: Schema.Array(
          Schema.Struct({ id: ChartMetric, label: Schema.String }).annotate({
            identifier: "ChartMetricChoice",
          }),
        ),
        maximum: Schema.Number,
        ticks: Schema.Array(Tick),
        dates: Schema.Array(DateMark),
        series: Schema.Array(
          Schema.Struct({ id: Provider, label: Schema.String, color: Schema.String }).annotate({
            identifier: "ChartSeries",
          }),
        ),
        prompt: Schema.String,
      }).annotate({ identifier: "Chart" }),
      metrics: Schema.Array(Fact),
      breakdown: Schema.Struct({
        title: Schema.String,
        dimension: Breakdown,
        dimensions: Schema.Array(
          Schema.Struct({ id: Breakdown, label: Schema.String }).annotate({
            identifier: "BreakdownChoice",
          }),
        ),
        rows: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            title: Schema.String,
            detail: Schema.String,
            tokens: Schema.String,
            tokensDetail: Schema.String,
            cost: Schema.String,
            costDetail: Schema.String,
          }).annotate({ identifier: "BreakdownRow" }),
        ),
      }).annotate({ identifier: "BreakdownTable" }),
      coverage: Schema.Struct({
        title: Schema.String,
        facts: Schema.Array(
          Schema.Struct({
            id: Schema.Literals(["sources", "scan", "pricing", "state"]).annotate({
              identifier: "CoverageKind",
            }),
            label: Schema.String,
            value: Schema.String,
            detail: Schema.String,
          }).annotate({ identifier: "CoverageFact" }),
        ),
      }).annotate({ identifier: "Coverage" }),
    }).annotate({ identifier: "Report" }),
  ),
});

const Work = Schema.Struct({
  kind: Schema.Literal("activity"),
  projectLabel: Schema.String,
  projects: Schema.Array(Choice),
  selectedProjectId: Schema.String,
  modelLabel: Schema.String,
  models: Schema.Array(Choice),
  selectedModelId: Schema.String,
  intro: Schema.String,
  facts: Schema.Array(
    Schema.Struct({
      id: Schema.Literals(["time", "turns", "chats", "tools", "files"]).annotate({
        identifier: "WorkFactKind",
      }),
      label: Schema.String,
      value: Schema.String,
      detail: Schema.String,
    }).annotate({ identifier: "WorkFact" }),
  ),
  rhythm: Schema.Struct({
    title: Schema.String,
    metric: WorkMetric,
    metrics: Schema.Array(
      Schema.Struct({ id: WorkMetric, label: Schema.String }).annotate({
        identifier: "WorkMetricChoice",
      }),
    ),
    /** Empty places before the first day, in a column that starts on Sunday. */
    leadingDays: Schema.Int,
    /** How strongly each `level` of a day is drawn. */
    opacities: Schema.Array(Schema.Number),
    less: Schema.String,
    more: Schema.String,
    prompt: Schema.String,
    facts: Schema.Array(Fact),
  }).annotate({ identifier: "Rhythm" }),
  projectBars: Schema.Struct({
    title: Schema.String,
    empty: Schema.String,
    rows: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        value: Schema.String,
        /** Of the largest, from 0 to 1. */
        share: Schema.Number,
        color: Schema.String,
      }).annotate({ identifier: "ProjectBar" }),
    ),
  }).annotate({ identifier: "ProjectBars" }),
  changes: Schema.Struct({
    dayLabel: Schema.String,
    linesLabel: Schema.String,
    title: Schema.String,
    /** Files, lines added and lines removed. */
    facts: Schema.Array(Fact),
    addedLabel: Schema.String,
    removedLabel: Schema.String,
    minimum: Schema.Number,
    maximum: Schema.Number,
    ticks: Schema.Array(Tick),
    dates: Schema.Array(DateMark),
    prompt: Schema.String,
  }).annotate({ identifier: "Changes" }),
  sourceControl: Schema.Struct({
    title: Schema.String,
    facts: Schema.Array(Fact),
    pullRequests: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        detail: Schema.String,
        state: Schema.String,
        isMerged: Schema.Boolean,
      }).annotate({ identifier: "PullRequest" }),
    ),
    empty: Schema.String,
  }).annotate({ identifier: "SourceControl" }),
});

export const usageContract = defineFeature("usage", {
  topics: {
    /** The Usage tab. What it shows and how it is filtered outlives the subscription. */
    screen: topic({
      params: Empty,
      state: Schema.Struct({
        title: Schema.String,
        machines: Schema.Array(Machine),
        /** Null for every connected one. */
        selectedMachineId: Schema.NullOr(Schema.String),
        allowsAllMachines: Schema.Boolean,
        machinesTitle: Schema.String,
        /** Under "All machines" on the button: "2 online", "Reconnecting…". */
        machinesStatus: Schema.String,
        /** Under it in the picker: "2 of 4 online". */
        machinesDetail: Schema.String,
        view: View,
        views: Schema.Array(
          Schema.Struct({ id: View, label: Schema.String }).annotate({ identifier: "ViewChoice" }),
        ),
        range: Range,
        rangesLabel: Schema.String,
        /** Empty for a view without a date window. */
        ranges: Schema.Array(
          Schema.Struct({
            id: Range,
            label: Schema.String,
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "RangeChoice" }),
        ),
        /** Machines answer again while the last numbers stay; a pull's too. */
        isRefreshing: Schema.Boolean,
        /** Beside the title while the app itself asks again. */
        updating: Schema.NullOr(Schema.String),
        /** Machines that could not answer, beside what the others did. */
        notices: Schema.Array(Notice),
        content: Schema.Union([
          Schema.Struct({ kind: Schema.Literal("loading"), label: Schema.String }),
          Schema.Struct({
            kind: Schema.Literal("message"),
            title: Schema.String,
            detail: Schema.String,
            /** The button that asks again; null when that would not help. */
            retryLabel: Schema.NullOr(Schema.String),
          }),
          Limits,
          Recorded,
          Work,
        ]).annotate({ identifier: "Content" }),
      }),
      lists: {
        /** The usage chart, oldest day first; its values follow the chart's series. */
        usageDays: list(
          Schema.Struct({
            id: Schema.String,
            label: Schema.String,
            /** Null where nothing is known, which is a gap and not a zero. */
            values: Schema.Array(Schema.NullOr(Schema.Number)),
            texts: Schema.Array(Schema.String),
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "UsageDay" }),
        ),
        /** The heatmap and the code changes, oldest day first. */
        workDays: list(
          Schema.Struct({
            id: Schema.String,
            label: Schema.String,
            level: Schema.Int,
            amount: Schema.String,
            additions: Schema.Number,
            deletions: Schema.Number,
            added: Schema.String,
            removed: Schema.String,
            activityLabel: Schema.String,
            changesLabel: Schema.String,
          }).annotate({ identifier: "WorkDay" }),
        ),
      },
    }),
  },
  commands: {
    /** A link opened the tab: `tab` is the view it names, if it knows one. */
    openLink: command({
      payload: Schema.Struct({ tab: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    selectView: command({ payload: Schema.Struct({ view: View }), result: Empty }),
    selectRange: command({ payload: Schema.Struct({ range: Range }), result: Empty }),
    selectMachine: command({
      payload: Schema.Struct({ machineId: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    /** The tab is on screen with nothing above it. */
    setFocused: command({ payload: Schema.Struct({ focused: Schema.Boolean }), result: Empty }),
    /** A person asked again. Answers once every machine has. */
    refresh: command({ payload: Empty, result: Empty }),
    toggleProvider: command({ payload: Schema.Struct({ provider: Provider }), result: Empty }),
    selectChartMetric: command({ payload: Schema.Struct({ metric: ChartMetric }), result: Empty }),
    selectBreakdown: command({ payload: Schema.Struct({ dimension: Breakdown }), result: Empty }),
    showImportPage: command({ payload: Schema.Struct({ page: Schema.Int }), result: Empty }),
    selectProject: command({ payload: Schema.Struct({ projectId: Schema.String }), result: Empty }),
    selectModel: command({ payload: Schema.Struct({ modelId: Schema.String }), result: Empty }),
    selectWorkMetric: command({ payload: Schema.Struct({ metric: WorkMetric }), result: Empty }),
    /** One of the buttons of a Codex account's banked resets. */
    resetCredits: command({
      payload: Schema.Struct({
        environmentId: Schema.String,
        instanceId: Schema.String,
        action: Schema.Literals(["request", "confirm", "cancel", "load"]).annotate({
          identifier: "ResetAction",
        }),
      }),
      result: Empty,
    }),
  },
});
