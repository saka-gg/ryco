import { isChatProject } from "@ryco/shared/projectKind";

import { formatCount } from "@ryco/shared/String";

import { isPullOnlyShip } from "../../GitActionsControl.logic";
import { getOverviewSummary } from "../overviewSummary.logic";
import type {
  OverviewLayoutProps,
  OverviewPullRequestCheckRun,
  OverviewPullRequestState,
} from "../overviewTypes";
import {
  CROWN_RAIL_RING_GAP_PCT,
  CROWN_RING_MAX_SEGMENTS,
  CROWN_RING_MIN_SEGMENT_PCT,
} from "./crownLayout";
import type { CrownRailItem, CrownSection, CrownTone } from "./crownSections";
import type { CrownProject, CrownShipBinding, CrownShipPhase } from "./crownTypes";

/**
 * Pure view model for the Crown rail: per-icon badges, the check ring and the
 * crown face headline. Mirrors the prototype's `sum()`, `headline()` and
 * `segRing()` (output/overview-concepts/rail-island.html in git history).
 */

/** `current` marks the Ship step running now; check runs never use it. */
export type CheckRingState = "pass" | "fail" | "running" | "queued" | "current";

export interface CheckRingSegment {
  /** Run id, or `group:<state>` once the ring collapses. Stable across updates so arcs animate. */
  readonly key: string;
  readonly state: CheckRingState;
  /** Drawn length in `pathLength=100` units; the dash gap is `100 - len`. */
  readonly len: number;
  /** `stroke-dashoffset`. */
  readonly offset: number;
}

export type CrownCiState = "fail" | "running" | "pass" | "none";
export type CrownPrState = "open" | "draft" | "merged" | "closed";

export interface CrownRailSummary {
  /** Outside a git repository the source-control icons are hidden and never headline. */
  readonly isGitRepo: boolean;
  readonly changes: { readonly count: number };
  readonly checks: {
    readonly segments: ReadonlyArray<CheckRingSegment>;
    readonly ci: CrownCiState;
    readonly passed: number;
    readonly failed: number;
    readonly total: number;
  };
  /** `done`/`total` count completed steps only, like the prototype's arc and "Plan d/t". */
  readonly plan: {
    readonly pct: number;
    readonly done: number;
    readonly total: number;
    readonly active: boolean;
    readonly stepLabel: string | null;
  };
  /**
   * `count` is every agent the Agents tab lists (workflow coordinators never
   * count), `live` the running, queued and waiting ones.
   */
  readonly agents: { readonly count: number; readonly live: number };
  /** The servers the thread's agents and terminals started that still listen. */
  readonly servers: { readonly count: number };
  readonly pr: { readonly state: CrownPrState | null; readonly conflict: boolean };
  /** The thread's worktree or project notes have text. */
  readonly notes: { readonly filled: boolean };
  /**
   * The Ship button: `count` is the commits a push would publish (the face's
   * "to push" headline); `steps` and `label` what a click runs; `ready` lights
   * the icon while a click would ship. `landing` marks a click (or the run in
   * progress) that only pulls; the rocket then turns nose-down and the badge
   * counts the `incoming` commits.
   */
  readonly ship: {
    readonly count: number;
    readonly steps: number;
    readonly label: string | null;
    readonly disabledReason: string | null;
    readonly phase: CrownShipPhase;
    readonly ready: boolean;
    readonly landing: boolean;
    readonly incoming: number;
    /** The run in progress: its step count and the running step's index (-1 while arming). */
    readonly runSteps: number;
    readonly activeIndex: number;
  };
}

export interface CrownHeadline {
  readonly section: CrownSection;
  readonly tone: CrownTone;
  /** The face's status dot pulses: only while checks are running. */
  readonly pulse: boolean;
  readonly title: string;
  readonly sub: string;
}

export function checkRingStateForTone(tone: OverviewPullRequestCheckRun["tone"]): CheckRingState {
  switch (tone) {
    case "success":
      return "pass";
    case "failure":
    case "error":
      return "fail";
    case "running":
      return "running";
    default:
      return "queued";
  }
}

export interface CrownCheckCounts {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  /** Running plus pending: what the face reports as "in progress". */
  readonly inProgress: number;
  /** Failed run names, in run order. */
  readonly failedNames: ReadonlyArray<string>;
  readonly ci: CrownCiState;
}

/**
 * Tallies the latest check runs. Skipped / cancelled runs draw as queued on the
 * ring but are neither in progress nor failing, so a skipped job can't pin the
 * crown on "Checks running". With no run rows the rollup status decides `ci`.
 */
export function countCrownChecks(
  pullRequest: OverviewPullRequestState | null | undefined,
): CrownCheckCounts {
  const runs = pullRequest?.latestRuns ?? [];
  let passed = 0;
  let inProgress = 0;
  const failedNames: string[] = [];
  for (const run of runs) {
    if (run.tone === "success") passed += 1;
    else if (run.tone === "failure" || run.tone === "error") failedNames.push(run.name);
    else if (run.tone === "running" || run.tone === "pending") inProgress += 1;
  }
  if (runs.length === 0) {
    const status = pullRequest?.checkStatus;
    const failed = status?.kind === "failed" ? status.failedChecks.map((check) => check.name) : [];
    const ci: CrownCiState =
      status?.kind === "failed"
        ? "fail"
        : status?.kind === "running" || status?.kind === "pending"
          ? "running"
          : status?.kind === "passed"
            ? "pass"
            : "none";
    return {
      total: 0,
      passed: 0,
      failed: ci === "fail" ? Math.max(1, failed.length) : 0,
      inProgress: 0,
      failedNames: failed,
      ci,
    };
  }
  const ci: CrownCiState = failedNames.length > 0 ? "fail" : inProgress > 0 ? "running" : "pass";
  return { total: runs.length, passed, failed: failedNames.length, inProgress, failedNames, ci };
}

const NO_CHECKS: CrownCheckCounts = {
  total: 0,
  passed: 0,
  failed: 0,
  inProgress: 0,
  failedNames: [],
  ci: "none",
};

/** A change request's reported state, or null while no source has reported one. */
export function crownKnownPrState(
  state: string | undefined,
): Exclude<CrownPrState, "draft"> | null {
  const normalized = state?.toLowerCase();
  return normalized === "open" || normalized === "merged" || normalized === "closed"
    ? normalized
    : null;
}

/** The PR state the rail colours by; an unreported state reads as open. */
export function crownPrState(
  pullRequest: OverviewPullRequestState | null | undefined,
): CrownPrState | null {
  if (!pullRequest || typeof pullRequest.number !== "number") return null;
  const state = crownKnownPrState(pullRequest.state);
  if (state === "merged" || state === "closed") return state;
  return pullRequest.isDraft ? "draft" : "open";
}

/** The thread has a plan to show: steps, an explanation or a proposed plan. */
export function crownHasPlan(
  layout: Pick<OverviewLayoutProps, "activePlan" | "activeProposedPlan">,
): boolean {
  return (
    (layout.activePlan?.steps.length ?? 0) > 0 ||
    Boolean(layout.activePlan?.explanation) ||
    Boolean(layout.activeProposedPlan?.planMarkdown)
  );
}

/**
 * Commits a push would publish: the upstream ahead count, or for a branch that
 * was never pushed, its commits ahead of the default branch.
 */
export function crownShipCount(changes: OverviewLayoutProps["changes"]): number {
  if (!changes) return 0;
  if (changes.aheadCount > 0) return changes.aheadCount;
  if (changes.hasUpstream === false) return Math.max(0, changes.aheadOfDefaultCount ?? 0);
  return 0;
}

type CrownShipSummaryInput = Pick<
  CrownShipBinding,
  "steps" | "label" | "disabledReason" | "phase" | "runSteps" | "activeStep"
>;

function crownShipSummary(
  count: number,
  incoming: number,
  ship: CrownShipSummaryInput | undefined,
): CrownRailSummary["ship"] {
  const steps = ship?.steps.length ?? 0;
  const phase = ship?.phase ?? "idle";
  const runSteps = ship?.runSteps ?? [];
  return {
    count,
    steps,
    label: ship ? ship.label : null,
    disabledReason: ship?.disabledReason ?? null,
    phase,
    ready: steps > 0 && phase === "idle",
    landing: isPullOnlyShip(phase === "idle" ? (ship?.steps ?? []) : runSteps),
    incoming,
    runSteps: runSteps.length,
    activeIndex: ship?.activeStep ? runSteps.indexOf(ship.activeStep) : -1,
  };
}

/** The Ship button's ring while it runs: done steps pass, the running one is current. */
export function buildShipRingSegments(
  total: number,
  activeIndex: number,
  gap = CROWN_RAIL_RING_GAP_PCT,
): CheckRingSegment[] {
  if (total <= 0) return [];
  const slot = 100 / total;
  const appliedGap = total > 1 ? gap : 0;
  return Array.from({ length: total }, (_, index) => ({
    key: `ship:${index}`,
    state: index < activeIndex ? "pass" : index === activeIndex ? "current" : "queued",
    len: Math.max(slot - appliedGap, CROWN_RING_MIN_SEGMENT_PCT),
    offset: -(index * slot + appliedGap / 2),
  }));
}

/**
 * The prototype's `segRing()`: one arc per run in `pathLength=100` units, each
 * `100/n - gap` long (at least 0.6) and offset to start `gap/2` into its slot.
 * Above `maxSegments` runs, arcs merge into one per state (fail, running,
 * queued, pass) sized by count.
 */
export function buildCheckRingSegments(
  runs: ReadonlyArray<Pick<OverviewPullRequestCheckRun, "id" | "tone">>,
  opts: { readonly gapPct?: number; readonly maxSegments?: number } = {},
): CheckRingSegment[] {
  const gap = opts.gapPct ?? CROWN_RAIL_RING_GAP_PCT;
  const maxSegments = opts.maxSegments ?? CROWN_RING_MAX_SEGMENTS;
  const n = runs.length;
  if (n === 0) return [];

  const slots: Array<{ key: string; state: CheckRingState; weight: number }> =
    n <= maxSegments
      ? runs.map((run) => ({ key: run.id, state: checkRingStateForTone(run.tone), weight: 1 }))
      : collapseRingStates(runs);

  const segments: CheckRingSegment[] = [];
  let start = 0;
  for (const slot of slots) {
    const slotLen = (100 * slot.weight) / n;
    segments.push({
      key: slot.key,
      state: slot.state,
      len: Math.max(slotLen - gap, CROWN_RING_MIN_SEGMENT_PCT),
      offset: -(start + gap / 2),
    });
    start += slotLen;
  }
  return segments;
}

const COLLAPSED_RING_ORDER: ReadonlyArray<CheckRingState> = ["fail", "running", "queued", "pass"];

function collapseRingStates(
  runs: ReadonlyArray<Pick<OverviewPullRequestCheckRun, "tone">>,
): Array<{ key: string; state: CheckRingState; weight: number }> {
  const counts: Record<CheckRingState, number> = {
    fail: 0,
    running: 0,
    queued: 0,
    pass: 0,
    current: 0,
  };
  for (const run of runs) counts[checkRingStateForTone(run.tone)] += 1;
  return COLLAPSED_RING_ORDER.filter((state) => counts[state] > 0).map((state) => ({
    key: `group:${state}`,
    state,
    weight: counts[state],
  }));
}

export function buildCrownRailSummary(
  layout: OverviewLayoutProps,
  input: {
    readonly isGitRepo: boolean;
    readonly notesFilled?: boolean;
    readonly ship?: CrownShipSummaryInput | undefined;
    readonly serverCount?: number;
  },
): CrownRailSummary {
  const summary = getOverviewSummary(layout);
  const checks = input.isGitRepo ? countCrownChecks(layout.pullRequest) : NO_CHECKS;
  const steps = layout.activePlan?.steps ?? [];
  const activeStep = steps.find((step) => step.status === "inProgress") ?? null;
  const planDone = steps.filter((step) => step.status === "completed").length;
  const shipCount = input.isGitRepo ? crownShipCount(layout.changes) : 0;
  const prState = input.isGitRepo ? crownPrState(layout.pullRequest) : null;
  return {
    isGitRepo: input.isGitRepo,
    changes: { count: summary.fileCount },
    checks: {
      segments: input.isGitRepo ? buildCheckRingSegments(layout.pullRequest?.latestRuns ?? []) : [],
      ci: checks.ci,
      passed: checks.passed,
      failed: checks.failed,
      total: checks.total,
    },
    plan: {
      pct: steps.length > 0 ? Math.round((planDone / steps.length) * 100) : 0,
      done: planDone,
      total: steps.length,
      active: activeStep !== null,
      stepLabel: activeStep?.step ?? null,
    },
    agents: { count: summary.agentsTotal, live: summary.agentsRunning },
    servers: { count: input.serverCount ?? 0 },
    pr: {
      state: prState,
      conflict: prState !== null && layout.pullRequest?.hasMergeConflicts === true,
    },
    notes: { filled: input.notesFilled === true },
    ship: crownShipSummary(
      shipCount,
      input.isGitRepo ? (layout.changes?.behindCount ?? 0) : 0,
      input.isGitRepo ? input.ship : undefined,
    ),
  };
}

/**
 * What a rail button's badges, rings and colours say, for screen readers (its
 * `aria-description`; the label stays the section name). Null when there is
 * nothing beyond the label.
 */
export function crownRailItemDescription(
  item: CrownRailItem,
  summary: CrownRailSummary,
): string | null {
  switch (item.key) {
    case "changes":
      return summary.changes.count > 0
        ? `${formatCount(summary.changes.count, "file")} changed`
        : "No changes";
    case "checks": {
      const { ci, passed, failed, total } = summary.checks;
      const tally = total > 0 ? `${passed} of ${total} passed` : null;
      if (ci === "fail") return `${formatCount(failed, "check")} failing`;
      if (ci === "running") return tally ? `Running, ${tally}` : "Running";
      if (ci === "pass") return "All checks passed";
      return "No checks";
    }
    case "plan":
      return summary.plan.total > 0
        ? `${summary.plan.done} of ${formatCount(summary.plan.total, "step")} done`
        : "No plan";
    case "agents": {
      const { count, live } = summary.agents;
      if (count === 0) return "No subagents";
      return live > 0
        ? `${formatCount(count, "subagent")}, ${live} active`
        : formatCount(count, "subagent");
    }
    case "servers":
      return summary.servers.count > 0
        ? `${formatCount(summary.servers.count, "server")} running`
        : "No servers";
    case "pr": {
      const { state, conflict } = summary.pr;
      if (state === null) return "No pull request";
      return conflict ? `${state}, has conflicts` : state;
    }
    case "notes":
      return summary.notes.filled ? "Has notes" : null;
    case "ship": {
      const { phase, steps, label, disabledReason, landing, incoming } = summary.ship;
      if (phase === "arming") return "Starting, click again to cancel";
      if (phase === "running") return landing ? "Pulling" : "Shipping";
      if (steps > 0 && label)
        return landing && incoming > 0 ? `${label}, ${incoming} incoming` : label;
      return disabledReason ?? "Nothing to ship";
    }
    case "project":
      return null;
  }
}

/** The crown face: what matters most right now. Failing > running > unpushed > plan > passed > neutral. */
export function resolveCrownHeadline(
  summary: CrownRailSummary,
  layout: OverviewLayoutProps,
): CrownHeadline {
  const checks = summary.isGitRepo ? countCrownChecks(layout.pullRequest) : NO_CHECKS;
  const refName = layout.changes?.refName ?? "";
  if (checks.ci === "fail") {
    return {
      section: "checks",
      tone: "danger",
      pulse: false,
      title: `${formatCount(checks.failed, "check")} failing`,
      sub: checks.failedNames[0] ?? "",
    };
  }
  if (checks.ci === "running") {
    return {
      section: "checks",
      tone: "warning",
      pulse: true,
      title: checks.total > 0 ? `Checks ${checks.passed}/${checks.total}` : "Checks running",
      sub: checks.inProgress > 0 ? `${checks.inProgress} in progress` : "In progress",
    };
  }
  if (summary.ship.count > 0) {
    return {
      section: "branch",
      tone: "info",
      pulse: false,
      title: `${summary.ship.count} to push`,
      sub: refName,
    };
  }
  if (summary.plan.active) {
    return {
      section: "plan",
      tone: "plan",
      pulse: false,
      title: `Plan ${summary.plan.done}/${summary.plan.total}`,
      sub: summary.plan.stepLabel ?? "",
    };
  }
  if (checks.ci === "pass") {
    const prNumber = layout.pullRequest?.number;
    return {
      section: "checks",
      tone: "success",
      pulse: false,
      title: "All checks passed",
      sub: typeof prNumber === "number" ? `PR #${prNumber}` : refName,
    };
  }
  return {
    section: summary.isGitRepo ? "branch" : "plan",
    tone: "neutral",
    pulse: false,
    title: "Overview",
    sub: refName,
  };
}

/** What the crown face's logo disc shows. */
export type CrownFaceLogo =
  | { readonly kind: "project"; readonly project: CrownProject }
  /** A "No project" chat: the chat glyph its "No project" label wears elsewhere. */
  | { readonly kind: "chat" }
  /** A thread whose project is not (yet) known. */
  | { readonly kind: "folder" };

/**
 * The face's logo: the project's favicon, avatar or monogram, except for a
 * chat. A chat's project is a Ryco-managed folder named after the chat, so its
 * favicon lookup finds nothing and its monogram would spell the chat's title
 * as if it were a project; it shows the chat glyph instead, also before its
 * first send creates the project (`isChat` without a project).
 */
export function resolveCrownFaceLogo(input: {
  readonly project: CrownProject | null | undefined;
  readonly isChat: boolean;
}): CrownFaceLogo {
  if (input.isChat || isChatProject(input.project)) return { kind: "chat" };
  return input.project ? { kind: "project", project: input.project } : { kind: "folder" };
}
