// FILE: ComposerDeck.tsx
// Purpose: The deck on the composer: one line for everything that runs, what each part of it
//          opens, and, one at a time, what needs the reader. It joins onto the message below it.
// Layer: Composer
// Exports: ComposerDeck

import { aimAnswer, useAnswerTarget } from "./answerTarget";
import {
  emptyAgentPanelModel,
  isActiveSubagentStatus,
  agentWorkflowMembers,
  buildAgentRosterIdentity,
  resolveAgentRowIdentity,
  type RuntimeSubagent,
} from "../../threadWorkspaceViewModel";
import type { ThreadId } from "@ryco/contracts";
import { CheckIcon, ChevronRightIcon, MessageCircleIcon, XIcon } from "lucide-react";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useAgentControlDecisions } from "../agent-control/useAgentControlDecisions";
import { pendingQuestionKey } from "../chat/usePendingQuestion";
import { summarizeThreadLiveWork, ThreadLiveWorkContext } from "../delegation/threadLiveWork";
import { ApprovalAsk } from "./ApprovalAsk";
import type { AskPlace } from "./askTarget";
import { ComposerDeckContext, type ComposerDeckModel } from "./composerDeckContext";
import "./composerDeck.css";
import { ControlAsk, PlanAsk } from "./ControlAsk";
import {
  bumpedKinds,
  deckNews,
  nextAskView,
  NO_ASKS,
  showAsk,
  turnAskView,
  type AskEntry,
  type DeckNews,
  type DeckPanelId,
  type DeckSnapshot,
} from "./deck.logic";
import {
  agentsChip,
  goalChip,
  logChip,
  originChip,
  queueChip,
  tasksChip,
  threadsChip,
  watchChip,
  type DeckChipId,
  type DeckChipView,
} from "./deckChips";
import { deckAnimate, deckMotionOff } from "./deckMotion";
import {
  AgentsPanel,
  GoalPanel,
  LogPanel,
  OriginPanel,
  TasksPanel,
  ThreadsPanel,
  WatchPanel,
  type WatchedPullRequest,
} from "./DeckPanels";
import { AskPagerContext, Changing } from "./deckParts";
import { Flip } from "./Flip";
import { Morph } from "./Morph";
import { ChildAsk, OptionalAsk, QuestionAsk } from "./QuestionAsk";
import { QueuePanel } from "./QueuePanel";
import { HandoffAsk, SecretAsk, useThreadRequests } from "./RequestAsks";
import { useDeckBatch } from "./useDeckBatch";
import { useTaskStops } from "./useDeckTasks";
import { useThreadDelegation } from "./useThreadDelegation";
import { WatchFeed } from "./WatchFeed";

/** One that slides in under a click is not answered by that click. */
const CLICK_GUARD_MS = 350;
const NEWS_MS = 3_400;
const SLIDE_PX = 26;

export function ComposerDeck() {
  const model = use(ComposerDeckContext);
  // Keyed: what is open, and which question is in view, belong to one chat.
  return model === null ? null : <ThreadDeck key={model.threadKey} model={model} />;
}

interface AskItem extends AskEntry {
  readonly node: (place: AskPlace) => ReactNode;
}

function ThreadDeck({ model }: { readonly model: ComposerDeckModel }) {
  const { environmentId, threadId, threadKey, queue, goal } = model;
  const liveWork = use(ThreadLiveWorkContext);
  const delegation = useThreadDelegation(environmentId, threadId);
  const [wanted, setWanted] = useState<DeckPanelId | null>(null);
  const [pullRequests, setPullRequests] = useState<Readonly<Record<string, WatchedPullRequest>>>(
    {},
  );
  const onRead = useCallback(
    (watchId: string, pullRequest: WatchedPullRequest) =>
      setPullRequests((current) => ({ ...current, [watchId]: pullRequest })),
    [],
  );
  const stops = useTaskStops(liveWork?.onStopTask ?? null);

  /* ---- what runs ---- */

  const opens = (id: DeckPanelId) => wanted === id || wanted === "all";
  const panelModel = liveWork?.agentPanelModel ?? emptyAgentPanelModel();
  const allAgents = useMemo(
    () =>
      [...panelModel.workflows.flatMap(agentWorkflowMembers), ...panelModel.directAgents].map(
        (agent) => ({ id: agent.id, live: isActiveSubagentStatus(agent.status), agent }),
      ),
    [panelModel],
  );
  const agents = useDeckBatch(allAgents, opens("agents")).map(({ agent }) => agent);
  const roster = useMemo(() => buildAgentRosterIdentity(panelModel), [panelModel]);
  const labelOf = (agent: RuntimeSubagent) => resolveAgentRowIdentity(agent, roster).label;
  const more = Math.max(0, panelModel.liveCount - allAgents.filter(({ live }) => live).length);
  const threads = useDeckBatch(
    delegation.children.map((child) => ({
      id: child.thread.id,
      live: child.tone === "working" || child.tone === "attention" || child.failed,
      child,
    })),
    opens("threads"),
  ).map(({ child }) => child);
  const summary = liveWork === null ? null : summarizeThreadLiveWork(liveWork);
  const watches = threadId === null ? null : (model.watches ?? null);
  const tasks = liveWork !== null && summary !== null && (summary.tasksLabel ?? summary.idleLabel);
  const from = delegation.origin?.parentId ?? delegation.origin?.managerId ?? null;

  const chips: DeckChipView[] = [];
  if (goal) chips.push(goalChip(goal.goal));
  if (from !== null) chips.push(originChip(delegation.titleOf(from)));
  if (agents.length + more > 0) chips.push(agentsChip(agents, labelOf, more));
  if (threads.length > 0) chips.push(threadsChip(threads));
  else if (delegation.log.length > 0) chips.push(logChip(delegation.log.length));
  if (watches && watches.active.length > 0) chips.push(watchChip(watches.active, pullRequests));
  if (tasks) chips.push(tasksChip(liveWork, summary));
  if (queue.rows.length > 0) chips.push(queueChip(queue));

  // What is open closes with the last of its kind; everything needs more than one kind.
  const open: DeckPanelId | null =
    wanted === "all"
      ? chips.length > 1
        ? "all"
        : (chips[0]?.id ?? null)
      : chips.some((chip) => chip.id === wanted)
        ? wanted
        : null;
  if (open !== wanted) setWanted(open);

  /* ---- what needs the reader ---- */

  const requests = useThreadRequests({
    environmentId,
    activities: model.activities,
    disabledReason: model.requestsDisabledReason,
  });
  const decisions = useAgentControlDecisions(environmentId);
  const [ready, setReady] = useState<ReadonlySet<string>>(() => new Set());
  const onReady = useCallback(
    (askId: string, isReady: boolean) =>
      setReady((current) => {
        if (current.has(askId) === isReady) return current;
        const next = new Set(current);
        if (isReady) next.add(askId);
        else next.delete(askId);
        return next;
      }),
    [],
  );
  const { approvals, question, optional, plan } = model;
  const items: AskItem[] = approvals.pending.map((approval) => ({
    id: `approval:${approval.requestId}`,
    blocking: true,
    node: (place) => (
      <ApprovalAsk
        place={place}
        environmentId={environmentId}
        approval={approval}
        responding={approvals.respondingIds.includes(approval.requestId)}
        onRespond={approvals.onRespond}
        canRedirect={approvals.canRedirect(approval)}
        icon={<MessageCircleIcon aria-hidden />}
        who="This chat"
      />
    ),
  }));
  // Oldest first, as they would have lined up had the reader been here.
  for (const proposal of delegation.pending.toReversed()) {
    items.push({
      id: `control:${proposal.proposalId}`,
      blocking: true,
      node: () => (
        <ControlAsk
          environmentId={environmentId}
          proposal={proposal}
          decisions={decisions}
          getThreadTitle={delegation.getThreadTitle}
        />
      ),
    });
  }
  if (question) {
    items.push({
      id: `question:${pendingQuestionKey(question.controls.prompt)}`,
      blocking: true,
      node: (place) => (
        <QuestionAsk
          place={place}
          controls={question.controls}
          onAnswer={question.onAnswer}
          onPrevious={question.onPrevious}
          icon={<MessageCircleIcon aria-hidden />}
          who="This chat"
          state="is waiting"
        />
      ),
    });
  }
  const childAsk = (id: ThreadId) => `child:${id}`;
  for (const { thread, tone } of delegation.children) {
    if (tone !== "attention") continue;
    items.push({
      id: childAsk(thread.id),
      blocking: true,
      node: (place) => (
        <ChildAsk
          place={place}
          environmentId={environmentId}
          threadId={thread.id}
          title={thread.title}
          onReady={onReady}
        />
      ),
    });
  }
  if (threadId !== null) {
    for (const request of requests.secrets) {
      items.push({
        id: `secret:${request.requestId}`,
        blocking: true,
        node: () => (
          <SecretAsk
            environmentId={environmentId}
            threadId={threadId}
            request={request}
            reason={requests.secretsReason}
          />
        ),
      });
    }
    for (const request of requests.handoffs) {
      items.push({
        id: `handoff:${request.requestId}`,
        blocking: true,
        node: () => (
          <HandoffAsk
            environmentId={environmentId}
            threadId={threadId}
            request={request}
            reason={requests.handoffsReason}
            showHandler={model.showHandler}
            hint={requests.hints?.get(request.requestId)}
          />
        ),
      });
    }
    if (plan) {
      items.push({
        id: `plan:${plan.id}`,
        blocking: false,
        node: () => <PlanAsk markdown={plan.markdown} />,
      });
    }
    // The newest is the likeliest still to matter.
    for (const input of optional.inputs.toReversed()) {
      items.push({
        id: `optional:${pendingQuestionKey(input)}`,
        blocking: false,
        node: (place) => (
          <OptionalAsk
            place={place}
            environmentId={environmentId}
            threadId={threadId}
            input={input}
            questions={optional}
          />
        ),
      });
    }
  }
  // A chat's question joins the line once it has arrived here.
  const asks = items.filter((item) => !item.id.startsWith("child:") || ready.has(item.id));

  const target = useAnswerTarget(threadKey);
  const [touched, setTouched] = useState(false);
  const [focused, setFocused] = useState(false);
  const [previous, setView] = useState(NO_ASKS);
  const view = nextAskView(
    previous,
    asks,
    touched || focused || (target !== null && target.askId === previous.shown),
  );
  if (view !== previous) {
    setView(view);
    if (view.shown !== previous.shown) {
      setTouched(false);
      setFocused(false);
    }
  }
  const { order, shown } = view;
  const lost = target !== null && !asks.some((ask) => ask.id === target.askId);
  useEffect(() => {
    if (lost) aimAnswer(threadKey, null);
  }, [lost, threadKey]);

  const shownAt = useRef(0);
  useLayoutEffect(() => {
    shownAt.current = performance.now();
  }, [shown]);
  const pointer = useRef<{ readonly x: number; readonly y: number } | null>(null);

  /* ---- what happened just now ---- */

  const line = useRef<HTMLDivElement>(null);
  const snapshot: DeckSnapshot = {
    agents: agents.map((agent) => ({
      id: agent.id,
      name: labelOf(agent),
      state: isActiveSubagentStatus(agent.status)
        ? "live"
        : agent.status === "completed"
          ? "done"
          : "failed",
    })),
    threads: delegation.children.map((child) => ({
      id: child.thread.id,
      name: child.thread.title,
      state: child.failed
        ? "failed"
        : child.tone === "attention"
          ? "ask"
          : child.tone === "working"
            ? "live"
            : "done",
    })),
    tasks: (liveWork?.work.tasks ?? []).map((task) => ({ id: task.id, name: task.title })),
    watches: (watches?.active ?? []).map((watch) => ({
      id: watch.watchId,
      name: `#${watch.number}`,
      failing: watch.failingChecks,
      passed: watch.passed,
    })),
    queue: queue.rows.map((row) => row.id),
  };
  const news = useDeckNews(snapshot, chips, line);

  const panelOf = (id: DeckChipId, bare: boolean): ReactNode => {
    switch (id) {
      case "goal":
        return goal ? <GoalPanel {...goal} /> : null;
      case "origin":
        return threadId === null ? null : (
          <OriginPanel environmentId={environmentId} threadId={threadId} delegation={delegation} />
        );
      case "agents":
        return threadId === null || liveWork === null ? null : (
          <AgentsPanel
            environmentId={environmentId}
            threadId={threadId}
            liveWork={liveWork}
            agents={agents}
            more={more}
            offersStopAll={summary?.offersStopAll === true && !tasks}
          />
        );
      case "threads":
        return (
          <ThreadsPanel
            environmentId={environmentId}
            delegation={delegation}
            threads={threads}
            bare={bare}
            answerable={
              new Set(
                threads
                  .map((child) => child.thread.id)
                  .filter((childId) => order.includes(childAsk(childId))),
              )
            }
            onAnswer={(childId) => setView((current) => showAsk(current, childAsk(childId)))}
          />
        );
      case "log":
        return <LogPanel environmentId={environmentId} delegation={delegation} />;
      case "watch":
        return threadId === null || !watches ? null : (
          <WatchPanel
            environmentId={environmentId}
            threadId={threadId}
            watches={watches}
            pullRequests={pullRequests}
          />
        );
      case "tasks":
        return liveWork === null || summary === null ? null : (
          <TasksPanel liveWork={liveWork} summary={summary} stops={stops} />
        );
      case "queue":
        return <QueuePanel queue={queue} bare={bare} />;
    }
  };

  const toggle = (id: DeckPanelId) => setWanted((current) => (current === id ? null : id));
  const running = chips.length > 0;
  const several = chips.length > 1;
  const asking = shown !== null;

  /* ---- Escape, from the deck or from the message below it: one thing at a time ---- */

  const root = useRef<HTMLDivElement>(null);
  const aiming = target !== null;
  useEffect(() => {
    const deck = root.current;
    const composer = deck?.parentElement;
    if (!deck || !composer || (open === null && !aiming)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // A dictation that ran, or a menu over the message, has taken it.
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (aiming) {
        aimAnswer(threadKey, null);
        return;
      }
      setWanted(null);
      if (deck.contains(document.activeElement)) {
        line.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
      }
    };
    composer.addEventListener("keydown", onKeyDown);
    return () => composer.removeEventListener("keydown", onKeyDown);
  }, [aiming, open, threadKey]);

  return (
    <div
      ref={root}
      className="deck"
      data-composer-deck
      data-on={running || asking}
      data-asks={asking}
    >
      {watches?.active.map((watch) => (
        <WatchFeed
          key={watch.watchId}
          environmentId={environmentId}
          cwd={model.cwd}
          watch={watch}
          onRead={onRead}
        />
      ))}
      <div className="deck-surface deck-run app-composer-surface" data-on={running}>
        <Morph
          shown={open}
          sizeKey={open === "all" ? chips.map((chip) => chip.id).join() : ""}
          items={
            open === null
              ? []
              : [
                  {
                    id: open,
                    node: (
                      <div className="deck-panel" data-testid={`composer-deck-panel-${open}`}>
                        {open === "all"
                          ? chips.map((chip) => (
                              <section key={chip.id} className="deck-group" aria-label={chip.group}>
                                <div className="deck-group-name">{chip.group}</div>
                                {panelOf(chip.id, true)}
                              </section>
                            ))
                          : panelOf(open, false)}
                      </div>
                    ),
                  },
                ]
          }
        />
        <Morph
          shown={running ? "line" : null}
          items={
            running
              ? [
                  {
                    id: "line",
                    node: (
                      <div ref={line}>
                        <DeckLine chips={chips} open={open} onToggle={toggle} news={news}>
                          {several ? (
                            <button
                              type="button"
                              className="deck-all"
                              aria-label="Show everything that runs"
                              title="Show everything that runs"
                              aria-expanded={open === "all"}
                              onClick={() => toggle("all")}
                            >
                              <ChevronRightIcon aria-hidden />
                            </button>
                          ) : null}
                        </DeckLine>
                      </div>
                    ),
                  },
                ]
              : []
          }
        />
      </div>
      <div
        className="deck-surface deck-asks app-composer-surface"
        data-on={asking}
        data-under={running}
        onClickCapture={(event) => {
          if (performance.now() - shownAt.current >= CLICK_GUARD_MS) return;
          if (event.target instanceof Element && event.target.closest("[data-deck-pager]")) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onPointerMove={(event) => {
          // Content that slides under a resting pointer also reports a move.
          const last = pointer.current;
          pointer.current = { x: event.clientX, y: event.clientY };
          if (last && (last.x !== event.clientX || last.y !== event.clientY)) setTouched(true);
        }}
        onPointerLeave={() => {
          pointer.current = null;
          setTouched(false);
        }}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
      >
        <Morph
          keepMounted
          shown={shown}
          from={view.direction * SLIDE_PX}
          items={items.map((item) => ({
            id: item.id,
            node: (
              <AskPagerContext
                value={{
                  position: order.indexOf(item.id),
                  count: order.length,
                  onTurn: (step) => setView((current) => turnAskView(current, step)),
                }}
              >
                {item.node({
                  askId: item.id,
                  threadKey,
                  inView: item.id === shown,
                  onFocusMessage: model.onFocusMessage,
                })}
              </AskPagerContext>
            ),
          }))}
        />
      </div>
    </div>
  );
}

/** A word on what just finished or failed, and a nudge of the chip it belongs to. */
function useDeckNews(
  snapshot: DeckSnapshot,
  chips: ReadonlyArray<DeckChipView>,
  line: React.RefObject<HTMLDivElement | null>,
): (DeckNews & { readonly id: number }) | null {
  const [news, setNews] = useState<(DeckNews & { readonly id: number }) | null>(null);
  const before = useRef({ snapshot, chips });
  const look = useEffectEvent(() => {
    const last = before.current;
    before.current = { snapshot, chips };
    const latest = deckNews(last.snapshot, snapshot).at(-1);
    if (latest) setNews((current) => ({ ...latest, id: (current?.id ?? 0) + 1 }));
    if (deckMotionOff()) return;
    for (const kind of bumpedKinds(last.snapshot, snapshot)) {
      // One that just came has its own entrance.
      if (!last.chips.some((chip) => chip.id === kind)) continue;
      const chip = line.current?.querySelector(`[data-kind="${kind}"]`);
      if (!chip) continue;
      deckAnimate(
        chip,
        [
          {},
          {
            offset: 0.35,
            transform: "scale(1.06)",
            background: "color-mix(in srgb, var(--foreground) 14%, transparent)",
          },
          {},
        ],
        { duration: 500 },
      );
    }
  });
  const key = JSON.stringify(snapshot);
  useEffect(() => look(), [key]);
  useEffect(() => {
    if (news === null) return;
    const timer = window.setTimeout(() => setNews(null), NEWS_MS);
    return () => window.clearTimeout(timer);
  }, [news]);
  return news;
}

function DeckLine(props: {
  readonly chips: ReadonlyArray<DeckChipView>;
  readonly open: DeckPanelId | null;
  readonly onToggle: (id: DeckPanelId) => void;
  readonly news: (DeckNews & { readonly id: number }) | null;
  readonly children: ReactNode;
}) {
  const { chips, open, onToggle, news } = props;
  const solo = chips.length === 1;
  const detailOf = (chip: DeckChipView) => (solo && open !== chip.id ? chip.detail : "");
  return (
    <Flip
      axis="left"
      enter
      className="deck-line"
      data-many={!solo}
      data-testid="composer-deck-line"
      flipKey={[news?.id, ...chips.flatMap((chip) => [chip.id, chip.label, detailOf(chip)])].join(
        "\n",
      )}
    >
      {chips.map((chip) => {
        const detail = detailOf(chip);
        return (
          <button
            key={chip.id}
            type="button"
            className="deck-chip"
            data-flip={chip.id}
            data-kind={chip.id}
            data-tone={chip.tone}
            data-long={chip.long}
            aria-expanded={open === chip.id}
            aria-label={[chip.label, chip.detail].filter(Boolean).join(", ")}
            onClick={() => onToggle(chip.id)}
          >
            <span className="ld">{chip.mark}</span>
            <span className="lb">{chip.label}</span>
            <span className="nb">{chip.short}</span>
            {detail ? (
              <Changing text={detail} className="sb" shimmer={chip.shimmer === true} />
            ) : null}
          </button>
        );
      })}
      <span className="deck-news" role="status">
        {news ? (
          <span key={news.id} className="flex min-w-0 items-center gap-1.5">
            {news.tone === "bad" ? (
              <XIcon aria-hidden className="shrink-0 t-bad" />
            ) : (
              <CheckIcon aria-hidden className="shrink-0 t-ok" />
            )}
            <span className="trunc">{news.text}</span>
          </span>
        ) : null}
      </span>
      {props.children}
    </Flip>
  );
}
