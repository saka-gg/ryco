import {
  formatThreadGoalElapsed,
  planThreadGoalCommand,
  threadGoalCanResume,
  threadGoalTracksUsage,
  type ThreadGoalCommandPlan,
} from "@ryco/client-runtime/state/threads";
import {
  THREAD_GOAL_OBJECTIVE_MAX_CHARS,
  type ThreadGoal,
  type ThreadGoalStatus,
} from "@ryco/contracts/thread-goal";
import { formatTokenCount } from "@ryco/shared/tokenCount";

import { CommandFailure, type TopicSource } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { GoalAction, threadContract, ThreadParams } from "./contract.ts";
import { retryThreadGoalPlan } from "./model/threadGoalChange.ts";
import { createThreadReader, type ThreadReader, type ThreadView } from "./reader.ts";
import type { ThreadServices } from "./services.ts";
import { threadTexts, type ThreadTexts } from "./texts.ts";

type GoalTopic = (typeof threadContract)["topics"]["goal"];
type GoalState = GoalTopic["state"]["Type"];
type SentPlan = Extract<ThreadGoalCommandPlan, { readonly kind: "set" | "clear" }>;

const STATUS_TEXTS = {
  active: "goal.active",
  paused: "goal.paused",
  blocked: "goal.blocked",
  usageLimited: "goal.usageLimited",
  budgetLimited: "goal.budgetLimited",
  complete: "goal.complete",
} as const satisfies Record<ThreadGoalStatus, string>;

const STATUS_TONES = {
  active: "working",
  paused: "muted",
  blocked: "attention",
  usageLimited: "attention",
  budgetLimited: "attention",
  complete: "ready",
} as const satisfies Record<ThreadGoalStatus, string>;

/** Where the goal stands, or that a change of it is on its way or did not arrive. */
function headingOf({ status, synchronization }: ThreadGoal, t: ThreadTexts): string {
  if (synchronization?.state === "pending") return t("goal.updating");
  if (synchronization?.state === "failed") return t("goal.failed");
  // Its agent has no goals of its own: it is told what to keep in mind.
  if (synchronization?.state === "unsupported" && status === "active") return t("goal.reminder");
  return t(STATUS_TEXTS[status]);
}

function factsOf(goal: ThreadGoal, t: ThreadTexts): ReadonlyArray<string> {
  const { checks, tokenBudget, tokensUsed } = goal;
  const used = formatTokenCount(tokensUsed);
  return [
    ...(threadGoalTracksUsage(goal)
      ? [
          tokenBudget === null
            ? t("goal.tokens", { used })
            : t("goal.tokensOf", { used, budget: formatTokenCount(tokenBudget) }),
        ]
      : []),
    ...(checks ? [checks === 1 ? t("goal.check") : t("goal.checks", { count: checks })] : []),
  ];
}

const isRunning = ({ runningTurnId }: ThreadView) => runningTurnId !== null;

/**
 * When a clock that counts the goal's whole time would have started; null while it stands still.
 * The time the machine reported covers what came before its report, also within this turn.
 */
function clockStartOf(goal: ThreadGoal, view: ThreadView): string | null {
  const turn = view.chrome?.latestTurn;
  const startedAt = Math.max(
    Date.parse(turn?.startedAt ?? turn?.requestedAt ?? ""),
    Date.parse(goal.updatedAt),
  );
  const ticks = isRunning(view) && goal.status === "active" && goal.synchronization === undefined;
  return ticks && threadGoalTracksUsage(goal) && Number.isFinite(startedAt)
    ? new Date(startedAt - goal.timeUsedSeconds * 1_000).toISOString()
    : null;
}

function actionsOf(goal: ThreadGoal): ReadonlyArray<GoalAction> {
  const { status, synchronization } = goal;
  return [
    ...(status === "active" ? (["pause"] as const) : []),
    ...(threadGoalCanResume(status) ? (["resume"] as const) : []),
    ...(synchronization?.state === "pending" || synchronization?.state === "failed"
      ? (["retry"] as const)
      : []),
    "clear",
  ];
}

/** Why the goal cannot be changed now, or null. */
const blockOf = (view: ThreadView, t: ThreadTexts) =>
  view.connected && !view.cached.actionsDisabled ? null : (view.refusal ?? t("goal.reconnect"));

/** The goal's place under the header: that there is one, and where it stands. */
export function goalEntry(view: ThreadView, t: ThreadTexts) {
  const goal = view.chrome?.goal ?? null;
  if (goal === null) return null;
  const label = headingOf(goal, t);
  return {
    label,
    live: goal.status === "active" && isRunning(view),
    accessibilityLabel: t("goal.open", { state: label, objective: goal.objective }),
  };
}

export function goalTopic(services: ThreadServices, params: ThreadParams): TopicSource<GoalTopic> {
  const reader = createThreadReader(services, params);
  const { busy } = services.overlays;
  const stateOf = derived(
    (input: {
      readonly goal: ThreadGoal | null;
      readonly runningSince: string | null;
      readonly block: string | null;
      readonly busy: boolean;
      readonly t: ThreadTexts;
    }): { readonly state: GoalState; readonly lists: Record<string, never> } => {
      const { goal, runningSince, block, t } = input;
      const free = block === null && !input.busy;
      const synchronization = goal?.synchronization;
      const pending = synchronization?.state === "pending";
      return {
        state: {
          goal: goal && {
            objective: goal.objective,
            heading: headingOf(goal, t),
            tone:
              synchronization?.state === "failed"
                ? ("attention" as const)
                : STATUS_TONES[goal.status],
            runningSince,
            elapsedLabel:
              runningSince === null && threadGoalTracksUsage(goal)
                ? formatThreadGoalElapsed(goal.timeUsedSeconds)
                : null,
            facts: factsOf(goal, t),
            lastCheck: goal.lastCheck ?? null,
            note: pending
              ? t("goal.pendingNote")
              : synchronization?.state === "failed"
                ? (synchronization.error ?? t("goal.failedNote"))
                : synchronization?.state === "unsupported"
                  ? t("goal.reminderNote")
                  : null,
            failed: synchronization?.state === "failed",
            actions: actionsOf(goal).map((id) => ({
              id,
              label: t(`goal.${id}`),
              // A change nobody confirmed yet can be sent again, not changed once more.
              enabled: free && (!pending || id === "retry"),
            })),
          },
          canSet: free && !pending,
          maxLength: THREAD_GOAL_OBJECTIVE_MAX_CHARS,
          problem: block,
        },
        lists: {},
      };
    },
  );
  return {
    read: () => {
      const view = reader.read();
      const t = threadTexts.read();
      const goal = view.chrome?.goal ?? null;
      return stateOf({
        goal,
        runningSince: goal && clockStartOf(goal, view),
        block: blockOf(view, t),
        busy: busy.get(reader.key) !== undefined,
        t,
      });
    },
    subscribe: (onChange) => {
      const release = reader.retain(false);
      const stop = subscribeAll(
        [reader.subscribe, busy.subscribe, threadTexts.subscribe],
        onChange,
      );
      return () => {
        stop();
        release();
      };
    },
  };
}

/** What to send for a button or a written objective, by the rules of `/goal`. */
export function goalPlan(
  view: ThreadView,
  change: { readonly action: GoalAction } | { readonly objective: string },
): SentPlan {
  const t = threadTexts.read();
  const refuse = (message: string) => new CommandFailure("not-ready", message);
  const block = blockOf(view, t);
  if (block !== null) throw refuse(block);
  const goal = view.chrome?.goal ?? null;
  const running = isRunning(view);
  if ("action" in change) {
    if (goal === null || !actionsOf(goal).includes(change.action)) throw refuse(t("goal.changed"));
    if (change.action === "retry") return retryThreadGoalPlan(goal, running);
  }
  const plan = planThreadGoalCommand(
    "action" in change
      ? { action: change.action as Exclude<GoalAction, "retry"> }
      : { action: "set", objective: change.objective.trim() },
    { hasGoal: goal !== null, running },
  );
  if (plan.kind === "set" || plan.kind === "clear") return plan;
  throw refuse(t("goal.tooLong"));
}

export function sendGoalPlan(
  services: Pick<ThreadServices, "actions" | "requireApi">,
  reader: ThreadReader,
  plan: SentPlan,
) {
  return services.actions.sendThreadGoalPlan(
    services.requireApi(reader.environmentId),
    reader.threadId,
    plan,
  );
}
