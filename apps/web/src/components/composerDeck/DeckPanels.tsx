// FILE: DeckPanels.tsx
// Purpose: What a chip on the deck opens: the agents, the other chats, what is watched, what runs
//          in the background, the goal, and where this chat came from.
// Layer: Composer
// Exports: AgentsPanel, ThreadsPanel, WatchPanel, TasksPanel, GoalPanel, OriginPanel, LogPanel

import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  buildAgentControlProposalCardModel,
  completionReturnPresentation,
} from "@ryco/client-runtime/state/agentControl";
import {
  pullRequestWatchView,
  selectThreadDetailLoaded,
  threadForkReplyExcerpt,
  threadGoalCanResume,
  threadGoalChecksLabel,
  threadGoalElapsedSeconds,
  threadGoalHeading,
  threadGoalTracksUsage,
} from "@ryco/client-runtime/state/threads";
import type {
  EnvironmentId,
  MessageId,
  ServerConfig,
  ThreadId,
  ThreadPullRequestWatchShell,
  ThreadPullRequestWatchSummary,
} from "@ryco/contracts";
import type { BackgroundTask } from "@ryco/shared/backgroundWork";
import { formatTokenCount } from "@ryco/shared/tokenCount";
import {
  CheckIcon,
  GitForkIcon,
  GitPullRequestIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useThreadPendingRequests } from "../../hooks/useThreadPendingRequests";
import { useEnvironmentServerConfigSelector } from "../../hooks/useChatsAvailability";
import { usePullRequestWatchControl } from "../../rpc/useSourceControl";
import { selectDelegatedChildThreadsForThreadRef, useStore, type AppState } from "../../store";
import {
  agentActivityText,
  isActiveSubagentStatus,
  settledDuration,
  subagentMonogramInitials,
  SUBAGENT_STATUS_TEXT,
  type RuntimeSubagent,
} from "../../threadWorkspaceViewModel";
import { AgentControlProposalCard } from "../agent-control/AgentControlProposalCard";
import { AgentRosterProvider, useAgentRowIdentity } from "../agents/agentRoster";
import { AgentStopButton } from "../agents/AgentStopButton";
import { useSubagentStopAction } from "../agents/useSubagentStopAction";
import {
  formatDelegationDockAge,
  type DelegationDockChild,
} from "../delegation/delegationDock.logic";
import type { ThreadLiveWork, ThreadLiveWorkSummary } from "../delegation/threadLiveWork";
import { modelDisplayName } from "../inboxSidebar/inboxSidebarModel";
import { subagentAvatarColor } from "../sidebar/SubagentAvatar";
import type { DeckGoal } from "./composerDeckContext";
import { checkProgress, plural, type BarState } from "./deck.logic";
import {
  Act,
  AskTag,
  Bars,
  DeckRow,
  Done,
  Dot,
  Elapsed,
  Fold,
  formatElapsed,
  IconAct,
  Mono,
  Note,
  Spin,
  stopEnter,
} from "./deckParts";
import { RowList } from "./RowList";
import { taskElapsed, taskKey, type TaskStops } from "./useDeckTasks";
import type { ThreadDelegation } from "./useThreadDelegation";

const EXCERPT_CHARS = 280;

const Facts = ({ facts }: { readonly facts: ReadonlyArray<string | null | undefined | false> }) => {
  const known = facts.filter(Boolean) as string[];
  return known.length === 0 ? null : (
    <div className="deck-facts">
      {known.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
    </div>
  );
};

/* ---- agents ---- */

function AgentLine(props: {
  readonly agent: RuntimeSubagent;
  readonly onOpen: () => void;
  readonly stop: ReturnType<typeof useSubagentStopAction>;
}) {
  const { agent, stop } = props;
  const { label, role } = useAgentRowIdentity(agent);
  const live = isActiveSubagentStatus(agent.status);
  const activity = agentActivityText(agent);
  const stopped = agent.status === "cancelled" || agent.status === "interrupted";
  const since = agent.startedAt ? Date.parse(agent.startedAt) : NaN;
  const told = live ? null : (agent.error ?? agent.result);
  return (
    <DeckRow
      lead={
        live ? (
          <Mono
            initials={subagentMonogramInitials(label)}
            color={subagentAvatarColor(agent.title || agent.id)}
          />
        ) : agent.status === "failed" ? (
          <XIcon aria-hidden className="deck-appear t-bad" />
        ) : stopped ? (
          <XIcon aria-hidden />
        ) : (
          <Done />
        )
      }
      name={label}
      sub={activity ?? SUBAGENT_STATUS_TEXT[agent.status].label}
      shimmer={live && agent.status !== "waiting"}
      time={
        live ? Number.isFinite(since) ? <Elapsed since={since} /> : null : settledDuration(agent)
      }
      actions={
        <>
          <Act aria-label={`Open ${label}`} onClick={props.onOpen}>
            Open
          </Act>
          {stop && live ? (
            <AgentStopButton agent={agent} action={stop} variant="labeled" className="deck-act" />
          ) : null}
        </>
      }
      details={
        <>
          {told ? (
            <p className="whitespace-pre-wrap wrap-break-word">
              {threadForkReplyExcerpt(told, EXCERPT_CHARS)}
            </p>
          ) : activity ? (
            <p className="wrap-break-word">{activity}</p>
          ) : null}
          <Facts
            facts={[
              role,
              agent.model,
              agent.usage && `${formatTokenCount(agent.usage.totalTokens)} tokens`,
              agent.usage?.toolUses !== undefined && plural(agent.usage.toolUses, "tool call"),
              !told && !activity && SUBAGENT_STATUS_TEXT[agent.status].label,
            ]}
          />
        </>
      }
    />
  );
}

export function AgentsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly liveWork: ThreadLiveWork;
  readonly agents: ReadonlyArray<RuntimeSubagent>;
  /** Working agents of a large run that are not loaded here. */
  readonly more: number;
  /** They outlived the turn, and no background tasks stand beside them to say so. */
  readonly offersStopAll: boolean;
}) {
  const { environmentId, threadId, liveWork } = props;
  const threadRef = useMemo(
    () => scopeThreadRef(environmentId, threadId),
    [environmentId, threadId],
  );
  const stop = useSubagentStopAction(threadRef);
  return (
    <AgentRosterProvider model={liveWork.agentPanelModel}>
      <RowList
        label="Agents"
        items={props.agents.map((agent) => ({
          id: agent.id,
          node: (
            <AgentLine agent={agent} stop={stop} onOpen={() => liveWork.onOpenAgent(agent.id)} />
          ),
        }))}
      />
      {props.more > 0 ? (
        <Note actions={<Act onClick={liveWork.onOpenAgents}>Open Agents</Act>}>
          {props.more} more working
        </Note>
      ) : null}
      {props.offersStopAll ? <AfterTheTurn liveWork={liveWork} offersStopAll /> : null}
    </AgentRosterProvider>
  );
}

/* ---- chats this one started ---- */

/** A chat's latest reply: its latest turn's message, else the newest one loaded. */
function selectLatestReplyText(
  state: AppState,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assistantMessageId: MessageId | null,
): string | null {
  const environmentState = state.environmentStateById[environmentId];
  const messages = environmentState?.messageByThreadId[threadId];
  if (!messages) return null;
  const latest = assistantMessageId ? messages[assistantMessageId]?.text : undefined;
  if (latest?.trim()) return latest;
  const ids = environmentState?.messageIdsByThreadId[threadId] ?? [];
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    const message = messages[ids[index]!];
    if (message?.role === "assistant" && message.text.trim()) return message.text;
  }
  return null;
}

const selectProviders = (config: ServerConfig | null) => config?.providers ?? null;

/** What an opened chat last said. Its detail is held only while the row is open. */
function ThreadFacts({
  environmentId,
  child,
}: {
  readonly environmentId: EnvironmentId;
  readonly child: DelegationDockChild;
}) {
  const { thread, result } = child;
  const threadId = thread.id;
  const providers = useEnvironmentServerConfigSelector(environmentId, selectProviders);
  const { error } = useThreadPendingRequests({ environmentId, threadId, waiting: false });
  const threadRef = useMemo(
    () => scopeThreadRef(environmentId, threadId),
    [environmentId, threadId],
  );
  const loaded = useStore((state) => selectThreadDetailLoaded(state, threadRef));
  const assistantMessageId = thread.latestTurn?.assistantMessageId ?? null;
  const reply = useStore((state) =>
    selectLatestReplyText(state, environmentId, threadId, assistantMessageId),
  );
  return (
    <>
      <p className="wrap-break-word">
        {reply
          ? threadForkReplyExcerpt(reply, EXCERPT_CHARS)
          : loaded
            ? "No reply yet."
            : "Loading…"}
      </p>
      <Facts
        facts={[
          modelDisplayName(thread.modelSelection, providers) ?? thread.modelSelection?.model,
          thread.worktreePath && "own worktree",
          result?.detail,
          error,
        ]}
      />
    </>
  );
}

function ThreadLine(props: {
  readonly environmentId: EnvironmentId;
  readonly child: DelegationDockChild;
  readonly onOpen: () => void;
  /** Brings what it asks into view; null while there is nothing to answer here. */
  readonly onAnswer: (() => void) | null;
}) {
  const { child, onAnswer } = props;
  const { thread, tone, result, failed } = child;
  const asks = tone === "attention";
  const works = tone === "working";
  return (
    <DeckRow
      lead={
        works ? (
          <Spin />
        ) : asks ? (
          <Dot tone="am" />
        ) : failed ? (
          <XIcon aria-hidden className="deck-appear t-bad" />
        ) : tone === "done" ? (
          <Done />
        ) : (
          <GitForkIcon aria-hidden />
        )
      }
      name={thread.title}
      sub={child.state === "needs-input" ? "Needs you" : child.label}
      shimmer={works}
      time={
        child.runningSince ? (
          <Elapsed since={Date.parse(child.runningSince)} />
        ) : works || asks ? null : result ? (
          result.label
        ) : child.finishedAt ? (
          formatDelegationDockAge(child.finishedAt)
        ) : null
      }
      actions={
        <>
          {asks && onAnswer ? (
            <Act aria-label={`Answer ${thread.title}`} onClick={onAnswer}>
              Answer
            </Act>
          ) : null}
          <Act aria-label={`Open ${thread.title}`} onClick={props.onOpen}>
            Open chat
          </Act>
        </>
      }
      details={<ThreadFacts environmentId={props.environmentId} child={child} />}
    />
  );
}

export function ThreadsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly delegation: ThreadDelegation;
  readonly threads: ReadonlyArray<DelegationDockChild>;
  readonly bare: boolean;
  readonly answerable: ReadonlySet<ThreadId>;
  readonly onAnswer: (threadId: ThreadId) => void;
}) {
  const { delegation, environmentId, threads } = props;
  const returns = threads.some((child) => child.result !== null);
  return (
    <>
      {props.bare ? null : (
        <Note icon={<GitForkIcon aria-hidden />}>
          {returns
            ? "This chat gets each result as it comes."
            : "They work on their own. Open one to see its result."}
        </Note>
      )}
      <RowList
        className="deck-tree"
        label="Other chats"
        items={threads.map((child) => ({
          id: child.thread.id,
          node: (
            <ThreadLine
              environmentId={environmentId}
              child={child}
              onOpen={() => delegation.openThread(child.thread.id)}
              onAnswer={
                props.answerable.has(child.thread.id) ? () => props.onAnswer(child.thread.id) : null
              }
            />
          ),
        }))}
      />
      {!props.bare && delegation.log.length > 0 ? (
        <LogFold environmentId={environmentId} delegation={delegation} />
      ) : null}
    </>
  );
}

/* ---- what Agent Control did ---- */

function LogFold(props: {
  readonly environmentId: EnvironmentId;
  readonly delegation: ThreadDelegation;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Note
        actions={
          <Act aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {open ? "Hide" : "Show"}
          </Act>
        }
      >
        Agent Control activity · {props.delegation.log.length}
      </Note>
      <Fold open={open}>
        <LogPanel {...props} />
      </Fold>
    </>
  );
}

/** The thread's own Agent Control actions, newest first. */
export function LogPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly delegation: ThreadDelegation;
}) {
  const { log, getThreadTitle } = props.delegation;
  return (
    <RowList
      label="Agent Control activity"
      items={log.map((entry) => ({
        id: entry.proposal.proposalId,
        node: (
          <DeckRow
            lead={
              entry.tone === "success" ? (
                <CheckIcon aria-hidden className="t-ok" />
              ) : entry.tone === "danger" ? (
                <XIcon aria-hidden className="t-bad" />
              ) : entry.tone === "pending" ? (
                <Dot tone="am" />
              ) : entry.tone === "info" ? (
                <Dot tone="run" />
              ) : (
                <GitForkIcon aria-hidden />
              )
            }
            name={entry.action}
            sub={[entry.target, entry.status].filter(Boolean).join(" · ")}
            time={formatDelegationDockAge(entry.at)}
            details={
              <AgentControlProposalCard
                model={buildAgentControlProposalCardModel(entry.proposal, getThreadTitle)}
                environmentId={props.environmentId}
                getThreadTitle={getThreadTitle}
                isSubmitting={false}
                decisionError={null}
                disabledReason={null}
                onAccept={() => {}}
                onReject={() => {}}
              />
            }
          />
        ),
      }))}
    />
  );
}

/* ---- where this chat came from ---- */

export function OriginPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly delegation: ThreadDelegation;
}) {
  const { environmentId, threadId, delegation } = props;
  const parentId = delegation.origin?.parentId ?? null;
  const managerId = delegation.origin?.managerId ?? null;
  const ownReturn = delegation.origin?.ownReturn ?? null;
  const parentRef = useMemo(
    () => (parentId === null ? null : scopeThreadRef(environmentId, parentId)),
    [environmentId, parentId],
  );
  const siblings = useStore((state) =>
    parentRef === null
      ? 0
      : Math.max(0, selectDelegatedChildThreadsForThreadRef(state, parentRef).length - 1),
  );
  const task = useStore((state) => {
    if (parentId === null) return null;
    const environmentState = state.environmentStateById[environmentId];
    const messages = environmentState?.messageByThreadId[threadId];
    if (ownReturn !== null) return messages?.[ownReturn.initialMessageId]?.text ?? null;
    // Without a return naming the task message, only a window that starts at
    // the thread's beginning knows its first prompt.
    if (environmentState?.threadHistoryByThreadId?.[threadId]?.messages.hasMoreBefore !== false) {
      return null;
    }
    for (const id of environmentState.messageIdsByThreadId[threadId] ?? []) {
      const message = messages?.[id];
      if (message?.role === "user") return message.text;
    }
    return null;
  });
  const returned = ownReturn === null ? null : completionReturnPresentation(ownReturn.status);
  const link = (id: ThreadId) => (
    <a
      className="text-(--chat-link) underline-offset-2 hover:underline"
      href={delegation.threadHref(id)}
      onClick={(event) => {
        event.preventDefault();
        delegation.openThread(id);
      }}
    >
      {delegation.titleOf(id)}
    </a>
  );
  return (
    <div className="deck-ask" data-tight>
      {task ? <p className="deck-title">{threadForkReplyExcerpt(task, EXCERPT_CHARS)}</p> : null}
      {parentId !== null ? (
        <p>
          <span className="text-muted-foreground">Given by </span>
          {link(parentId)}
        </p>
      ) : null}
      {managerId !== null ? (
        <p>
          <span className="text-muted-foreground">Managed by </span>
          {link(managerId)}
        </p>
      ) : null}
      <Facts
        facts={[
          returned &&
            (returned.pending ? "The result goes back when this chat finishes" : returned.label),
          siblings > 0 && `${plural(siblings, "other chat")} from there`,
        ]}
      />
    </div>
  );
}

/* ---- pull requests ---- */

/** What the source-control host says about a watched pull request; null until it has. */
export interface WatchedPullRequest {
  readonly title: string | null;
  readonly states: ReadonlyArray<BarState>;
}

function WatchLine(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly watch: ThreadPullRequestWatchSummary;
  readonly watches: ThreadPullRequestWatchShell;
  readonly pullRequest: WatchedPullRequest | null;
}) {
  const { watch, pullRequest } = props;
  const { number, url } = watch;
  const target = useMemo(() => ({ number, url }), [number, url]);
  const control = usePullRequestWatchControl({
    environmentId: props.environmentId,
    threadId: props.threadId,
    target,
    watches: props.watches,
    closed: false,
  });
  const view = pullRequestWatchView(watch);
  const { autoFix } = watch;
  const states = pullRequest?.states ?? [];
  const disabled = !control.ready || control.pending;
  const said =
    watch.failingChecks > 0
      ? `${plural(watch.failingChecks, "check")} failing`
      : watch.passed
        ? "Checks passed"
        : "Waiting for the checks";
  return (
    <DeckRow
      openAtFirst
      lead={<GitPullRequestIcon aria-hidden />}
      name={[`#${number}`, pullRequest?.title].filter(Boolean).join(" ")}
      sub={states.length > 0 ? <Bars big states={states} /> : said}
      time={
        autoFix?.status === "fixing"
          ? `Fixing CI · ${autoFix.attempts} of ${autoFix.maxAttempts}`
          : states.length > 0
            ? `${checkProgress(states).passed} of ${states.length}`
            : null
      }
      details={
        <>
          <p>
            {watch.news || autoFix === null
              ? "Wakes this chat when a check fails, someone reviews, or the branch conflicts."
              : view.detail}
          </p>
          {watch.conflicting ? <p className="t-am">The branch conflicts with its base.</p> : null}
          {view.paused ? <p className="t-am">{view.label}</p> : null}
          {control.switchOffered ? (
            <div className="deck-switch-row">
              <span>Auto-fix CI</span>
              <button
                type="button"
                role="switch"
                className="deck-switch"
                aria-label="Auto-fix CI"
                aria-checked={control.autoFixChecked}
                disabled={disabled}
                title={control.ready ? undefined : "Reconnect to change Auto-fix CI"}
                onClick={() => control.run(control.autoFixChecked ? "auto-fix-off" : "auto-fix-on")}
              />
            </div>
          ) : null}
          <div className="deck-facts">
            {view.paused ? (
              <Act disabled={disabled} onClick={() => control.run("resume")}>
                <PlayIcon aria-hidden />
                Resume
              </Act>
            ) : null}
            {control.supported ? (
              <Act disabled={disabled} onClick={() => control.run("stop")}>
                <XIcon aria-hidden />
                Stop watching
              </Act>
            ) : null}
          </div>
        </>
      }
    />
  );
}

export function WatchPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly watches: ThreadPullRequestWatchShell;
  readonly pullRequests: Readonly<Record<string, WatchedPullRequest>>;
}) {
  return (
    <RowList
      label="Watching"
      items={props.watches.active.map((watch) => ({
        id: watch.watchId,
        node: (
          <WatchLine
            environmentId={props.environmentId}
            threadId={props.threadId}
            watch={watch}
            watches={props.watches}
            pullRequest={props.pullRequests[watch.watchId] ?? null}
          />
        ),
      }))}
    />
  );
}

/* ---- background tasks ---- */

const TASK_WORDS: Record<BackgroundTask["status"], string> = {
  idle: "Paused / idle",
  waiting: "Waiting",
  pending: "Pending",
  running: "Running",
};

/** What outlives the turn is not stopped by the composer's Stop, so it is offered here. */
function AfterTheTurn(props: {
  readonly liveWork: ThreadLiveWork;
  readonly offersStopAll: boolean;
  readonly label?: string | null;
}) {
  const { connected, mutationReady, stoppingAll, onStopAll } = props.liveWork;
  return (
    <Note
      {...(connected ? {} : { role: "status" as const })}
      actions={
        props.offersStopAll ? (
          <Act disabled={stoppingAll || !connected || !mutationReady} onClick={onStopAll}>
            {stoppingAll ? "Stopping…" : "Stop all"}
          </Act>
        ) : null
      }
    >
      {connected
        ? (props.label ?? "These keep going after the turn.")
        : "Connection lost · task status is unconfirmed"}
    </Note>
  );
}

export function TasksPanel(props: {
  readonly liveWork: ThreadLiveWork;
  readonly summary: ThreadLiveWorkSummary;
  readonly stops: TaskStops;
}) {
  const { liveWork, summary, stops } = props;
  const { work, connected, mutationReady } = liveWork;
  return (
    <>
      <RowList
        label="In background"
        items={work.tasks.map((task) => {
          const key = taskKey(task);
          const stopping = stops.pending.has(key);
          const error = stops.errors[key];
          const elapsed = taskElapsed(task, connected);
          return {
            id: key,
            node: (
              <div data-background-task={task.id}>
                <DeckRow
                  lead={
                    stopping ? (
                      <Spin />
                    ) : task.status === "idle" || !connected ? (
                      <PauseIcon aria-hidden />
                    ) : (
                      <Dot tone="run" />
                    )
                  }
                  name={task.title}
                  sub={
                    stopping
                      ? "Stopping…"
                      : connected
                        ? TASK_WORDS[task.status]
                        : "Status unconfirmed"
                  }
                  time={
                    elapsed.since === null ? (
                      formatElapsed(elapsed.before)
                    ) : (
                      <Elapsed since={elapsed.since} before={elapsed.before} />
                    )
                  }
                  actions={
                    <Act
                      aria-label={`Stop ${task.title}`}
                      disabled={
                        stopping ||
                        !connected ||
                        !mutationReady ||
                        !task.canStop ||
                        !task.runtimeSessionId
                      }
                      title={
                        task.canStop
                          ? undefined
                          : "This provider session cannot stop individual tasks"
                      }
                      onClick={() => stops.stop(task)}
                    >
                      Stop
                    </Act>
                  }
                />
                {error ? (
                  <p role="alert" className="t-bad px-8.5 pb-1.5 text-xs">
                    {error}
                  </p>
                ) : null}
              </div>
            ),
          };
        })}
      />
      {work.detailsOmitted ? (
        <p role="status" className="px-2.5 py-1 text-xs text-muted-foreground">
          Up to 100 task details are retained. Additional details are unavailable in this window;
          their current status is unknown.
        </p>
      ) : null}
      <AfterTheTurn
        liveWork={liveWork}
        offersStopAll={summary.offersStopAll}
        label={summary.idleLabel}
      />
    </>
  );
}

/* ---- the goal ---- */

function GoalTime({ goal, isRunning }: Pick<DeckGoal, "goal" | "isRunning">) {
  const [since, setSince] = useState(() => Date.now());
  useEffect(() => setSince(Date.now()), [goal.status, goal.updatedAt, isRunning]);
  const counts = goal.status === "active" && isRunning && goal.synchronization === undefined;
  return counts ? (
    <Elapsed since={since} before={goal.timeUsedSeconds * 1000} />
  ) : (
    <>{formatElapsed(threadGoalElapsedSeconds(goal, since, since, false) * 1000)}</>
  );
}

function GoalBudget({ goal, onBudgetChange }: Pick<DeckGoal, "goal" | "onBudgetChange">) {
  const saved = goal.tokenBudget?.toString() ?? "";
  const [seen, setSeen] = useState(saved);
  const [budget, setBudget] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  if (seen !== saved) {
    setSeen(saved);
    setBudget(saved);
  }
  const pending = goal.synchronization?.state === "pending";
  const save = () => {
    const next = budget.trim() === "" ? null : Number(budget);
    if (next !== null && (!Number.isSafeInteger(next) || next <= 0)) {
      setError("Enter a positive whole number, or leave blank for no limit.");
      return;
    }
    setError(null);
    void onBudgetChange(next);
  };
  return (
    <div className="deck-buttons">
      <span className="text-muted-foreground">Token budget</span>
      <input
        aria-label="Goal token budget"
        inputMode="numeric"
        value={budget}
        placeholder="No limit"
        disabled={pending}
        onChange={(event) => setBudget(event.target.value)}
        onKeyDown={(event) => stopEnter(event, save)}
        className="deck-field h-7! max-w-36 min-w-0!"
      />
      <Act disabled={pending || budget.trim() === saved} onClick={save}>
        Save budget
      </Act>
      {error ? (
        <AskTag tone="bad" role="alert">
          {error}
        </AskTag>
      ) : null}
      {goal.status === "budgetLimited" ? (
        <AskTag>Increase or remove the budget, then resume the goal.</AskTag>
      ) : null}
    </div>
  );
}

export function GoalPanel(props: DeckGoal) {
  const { goal } = props;
  const [budgetOpen, setBudgetOpen] = useState(false);
  const sync = goal.synchronization;
  const pending = sync?.state === "pending";
  // Codex counts time and tokens; Claude checks the goal instead; a reminder tracks nothing.
  const tracksUsage = threadGoalTracksUsage(goal);
  const checks = threadGoalChecksLabel(goal);
  const { tokenBudget } = goal;
  return (
    <div className="deck-ask">
      <div className="deck-title">{goal.objective}</div>
      {tracksUsage && tokenBudget !== null ? (
        <div className="deck-progress">
          <i style={{ width: `${Math.min(100, (goal.tokensUsed / tokenBudget) * 100)}%` }} />
        </div>
      ) : null}
      <div className="deck-buttons justify-between">
        <span className="deck-tag tabular-nums">
          {goal.status === "active" && sync?.state !== "unsupported"
            ? null
            : `${threadGoalHeading(goal)}${tracksUsage || checks ? " · " : ""}`}
          {tracksUsage ? (
            <>
              <GoalTime goal={goal} isRunning={props.isRunning} />
              {` · ${formatTokenCount(goal.tokensUsed)}${
                tokenBudget === null ? "" : ` of ${formatTokenCount(tokenBudget)}`
              } tokens`}
            </>
          ) : (
            checks
          )}
        </span>
        <fieldset disabled={pending} className="-mr-1.5 flex items-center gap-0.5">
          {tracksUsage ? (
            <Act aria-expanded={budgetOpen} onClick={() => setBudgetOpen((open) => !open)}>
              Budget
            </Act>
          ) : null}
          <IconAct label="Edit goal" onClick={props.onEdit}>
            <PencilIcon aria-hidden />
          </IconAct>
          {goal.status === "active" ? (
            <Act aria-label="Pause goal" onClick={() => props.onStatusChange("paused")}>
              <PauseIcon aria-hidden />
              Pause
            </Act>
          ) : threadGoalCanResume(goal.status) ? (
            <Act aria-label="Resume goal" onClick={() => props.onStatusChange("active")}>
              <PlayIcon aria-hidden />
              Resume
            </Act>
          ) : null}
          <Act aria-label="Clear goal" onClick={props.onClear}>
            <XIcon aria-hidden />
            Clear
          </Act>
        </fieldset>
      </div>
      {pending || sync?.state === "failed" ? (
        <div className="deck-buttons">
          {sync?.state === "failed" ? (
            <AskTag tone="bad" role="alert">
              {sync.error}
            </AskTag>
          ) : (
            <AskTag role="status">Waiting for provider confirmation.</AskTag>
          )}
          <Act onClick={props.onRetry}>Retry</Act>
        </div>
      ) : null}
      {goal.lastCheck ? (
        <p className="deck-tag wrap-break-word">Last check: {goal.lastCheck}</p>
      ) : null}
      {tracksUsage ? (
        <Fold open={budgetOpen || goal.status === "budgetLimited"}>
          <GoalBudget goal={goal} onBudgetChange={props.onBudgetChange} />
        </Fold>
      ) : null}
    </div>
  );
}
