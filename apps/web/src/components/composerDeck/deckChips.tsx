// FILE: deckChips.tsx
// Purpose: What each chip on the deck's line says: its mark, its count, and what is newest in it.
// Layer: Composer
// Exports: DeckChipView, agentsChip, threadsChip, watchChip, tasksChip, queueChip, goalChip,
//          originChip, logChip

import { describeQueueHold, type FollowUpQueueRow } from "@ryco/client-runtime/state/message-queue";
import { threadGoalHeading } from "@ryco/client-runtime/state/threads";
import type { ThreadGoal, ThreadPullRequestWatchSummary } from "@ryco/contracts";
import {
  CheckIcon,
  CornerDownRightIcon,
  EyeIcon,
  GitForkIcon,
  ListEndIcon,
  PauseIcon,
  PencilIcon,
  TargetIcon,
  TerminalIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  agentActivityText,
  isActiveSubagentStatus,
  subagentMonogramInitials,
  SUBAGENT_STATUS_TEXT,
  type RuntimeSubagent,
} from "../../threadWorkspaceViewModel";
import type { DelegationDockChild } from "../delegation/delegationDock.logic";
import type { ThreadLiveWork, ThreadLiveWorkSummary } from "../delegation/threadLiveWork";
import { subagentAvatarColor } from "../sidebar/SubagentAvatar";
import type { DeckQueue } from "./composerDeckContext";
import {
  agentsLabel,
  checkProgress,
  plural,
  threadsDetail,
  type BarState,
  type DeckPanelId,
} from "./deck.logic";
import { Bars, Mono } from "./deckParts";
import { Ring } from "./Ring";
import type { WatchedPullRequest } from "./DeckPanels";

export type DeckChipId = Exclude<DeckPanelId, "all">;

export interface DeckChipView {
  readonly id: DeckChipId;
  /** The name of its group among everything that runs. */
  readonly group: string;
  readonly mark: ReactNode;
  readonly label: string;
  /** What stands in for the label where there is no room for it. */
  readonly short: ReactNode;
  readonly detail: string;
  readonly shimmer?: boolean;
  readonly tone?: "warn" | "good" | undefined;
  /** The label is somebody's text, so it may be cut. */
  readonly long?: boolean;
}

export function goalChip(goal: ThreadGoal): DeckChipView {
  const { tokenBudget } = goal;
  const share = tokenBudget === null ? null : Math.min(1, goal.tokensUsed / tokenBudget);
  const reached = goal.status === "complete";
  return {
    id: "goal",
    group: "Goal",
    mark: share === null ? <TargetIcon aria-hidden /> : <Ring value={share} />,
    label: reached ? "Goal reached" : goal.status === "active" ? "Goal" : threadGoalHeading(goal),
    short: share === null ? "" : `${Math.round(share * 100)}%`,
    detail: goal.objective,
    tone: reached
      ? "good"
      : goal.status === "budgetLimited" || goal.synchronization?.state === "failed"
        ? "warn"
        : undefined,
  };
}

export const originChip = (from: string): DeckChipView => ({
  id: "origin",
  group: "Given by",
  mark: <CornerDownRightIcon aria-hidden />,
  label: `From ${from}`,
  short: "",
  detail: "",
  long: true,
});

export function agentsChip(
  agents: ReadonlyArray<RuntimeSubagent>,
  labelOf: (agent: RuntimeSubagent) => string,
  more: number,
): DeckChipView {
  const live = agents.filter((agent) => isActiveSubagentStatus(agent.status));
  const newest = live.reduce<RuntimeSubagent | undefined>(
    (latest, agent) => (latest && latest.updatedAt >= agent.updatedAt ? latest : agent),
    undefined,
  );
  const told = newest ?? agents.at(-1);
  return {
    id: "agents",
    group: "Agents",
    mark: agents
      .slice(0, 3)
      .map((agent) => (
        <Mono
          key={agent.id}
          initials={subagentMonogramInitials(labelOf(agent))}
          color={subagentAvatarColor(agent.title || agent.id)}
        />
      )),
    label: agentsLabel(live.length + more, agents.length + more),
    short: live.length + more || <CheckIcon aria-hidden />,
    detail: told
      ? `${labelOf(told)}: ${agentActivityText(told) ?? SUBAGENT_STATUS_TEXT[told.status].label}`
      : "",
    shimmer: live.length > 0,
  };
}

const threadBar = (child: DelegationDockChild): BarState =>
  child.failed
    ? "bad"
    : child.tone === "attention"
      ? "am"
      : child.tone === "working"
        ? "run"
        : child.tone === "done"
          ? "ok"
          : "wait";

export function threadsChip(threads: ReadonlyArray<DelegationDockChild>): DeckChipView {
  const states = threads.map(threadBar);
  const count = (state: BarState) => states.filter((other) => other === state).length;
  return {
    id: "threads",
    group: "Other chats",
    mark: <Bars states={states} />,
    label: plural(threads.length, "chat"),
    short: "",
    detail: threadsDetail({
      asking: count("am"),
      working: count("run"),
      failed: count("bad"),
      returned: count("ok"),
    }),
    tone: states.includes("am") ? "warn" : undefined,
  };
}

export function watchChip(
  watches: ReadonlyArray<ThreadPullRequestWatchSummary>,
  pullRequests: Readonly<Record<string, WatchedPullRequest>>,
): DeckChipView {
  const only = watches.length === 1 ? watches[0]! : null;
  const statesOf = (watch: ThreadPullRequestWatchSummary) =>
    pullRequests[watch.watchId]?.states ?? [];
  const fixing = watches.find((watch) => watch.autoFix?.status === "fixing");
  const told = watches[0]!;
  const states = statesOf(told);
  const green = watches.every((watch) => watch.passed && watch.failingChecks === 0);
  return {
    id: "watch",
    group: "Watching",
    mark: only && states.length > 0 ? <Bars states={states} /> : <EyeIcon aria-hidden />,
    label: only
      ? green
        ? `#${only.number} is green`
        : `#${only.number}`
      : `Watching ${watches.length}`,
    short: only ? `#${only.number}` : watches.length,
    detail: fixing
      ? `Fixing CI on #${fixing.number}`
      : told.conflicting
        ? "The branch conflicts"
        : states.length > 0
          ? `${checkProgress(states).passed} of ${states.length} passed`
          : told.failingChecks > 0
            ? `${plural(told.failingChecks, "check")} failing`
            : green
              ? "Checks passed"
              : "Waiting for the checks",
    tone: watches.some((watch) => watch.failingChecks > 0 || watch.conflicting)
      ? "warn"
      : green
        ? "good"
        : undefined,
  };
}

export function tasksChip(work: ThreadLiveWork, summary: ThreadLiveWorkSummary): DeckChipView {
  const { tasks } = work.work;
  return {
    id: "tasks",
    group: "In background",
    mark: <TerminalIcon aria-hidden />,
    label:
      tasks.length > 0
        ? `${tasks.length} in background`
        : (summary.idleLabel ?? summary.tasksLabel ?? "In background"),
    short: tasks.length || "",
    detail: tasks.map((task) => task.title).join(", "),
  };
}

/** What the line tells of the queue. */
interface QueueOnTheLine extends Pick<DeckQueue, "rows" | "hold" | "wait" | "editingId"> {
  readonly heldSends?:
    | ReadonlyMap<string, { readonly uploads: { readonly failed: boolean } }>
    | undefined;
}

/** Held back for a file that did not get through; what to do about it is on its row. */
const uploadFailed = (queue: QueueOnTheLine, row: FollowUpQueueRow) =>
  row.source === "local" && queue.heldSends?.get(row.id)?.uploads.failed === true;

export function queueChip(queue: QueueOnTheLine): DeckChipView {
  const { rows } = queue;
  const hold = queue.hold ?? null;
  const wait = queue.wait ?? null;
  // Sending now replaces this one, so the line says so whatever is open above it.
  const editing = rows.find((row) => row.id === (queue.editingId ?? null));
  if (editing) {
    return {
      id: "queue",
      group: "Queued",
      mark: <PencilIcon aria-hidden />,
      label: "Editing",
      short: rows.length,
      detail: editing.summary,
      tone: "warn",
    };
  }
  const failed = rows.filter((row) => row.status === "failed" || uploadFailed(queue, row));
  // Something the reader has to know of: it does not clear up by itself.
  const stuck = hold !== null || failed.length > 0 || (wait !== null && wait.kind !== "connecting");
  return {
    id: "queue",
    group: "Queued",
    mark: hold ? <PauseIcon aria-hidden /> : <ListEndIcon aria-hidden />,
    label: hold
      ? `${rows.length} on hold`
      : failed.length > 0
        ? `${failed.length} not sent`
        : `${rows.length} queued`,
    short: rows.length,
    detail: hold
      ? describeQueueHold(hold).title
      : (failed[0]?.summary ?? wait?.copy ?? rows[0]?.summary ?? ""),
    tone: stuck ? "warn" : undefined,
  };
}

/** Only where no chat this one started is on the line; else it is told in their panel. */
export const logChip = (count: number): DeckChipView => ({
  id: "log",
  group: "Agent Control",
  mark: <GitForkIcon aria-hidden />,
  label: "Agent Control",
  short: count,
  detail: plural(count, "action"),
});
