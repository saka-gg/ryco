// FILE: InterThreadMessageRow.tsx
// Purpose: A message another chat sent this one (an agent's `ryco_send_message`, or the result of
//          a task this chat delegated), or one a connected app or MCP client sent. It asks this
//          chat's agent for something, so it sits on the right like the person's own messages, but
//          outlined where theirs are filled, under a line that names who sent it and how that chat
//          relates to this one. It never reads as the sender taking charge.
// Layer: Web UI, desktop and tablet only. The frozen phone tier keeps its one-line fold
//        (`MessagesTimeline`). Copy is shared through `@ryco/client-runtime`.

import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  delegationReturnsHeadline,
  canReplyToDelegation,
  delegationReturnTarget,
  delegationReturnTone,
  delegationReturnVerb,
  INTER_THREAD_COPY,
  interThreadRelationOf,
  type DelegationReturnSection,
  type DelegationReturnTone,
  type InterThreadMessage,
  type InterThreadRelation,
} from "@ryco/client-runtime/state/threads/interThreadMessage";
import {
  MessageId,
  TurnId,
  WorktreeId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@ryco/contracts";
import { fullThreadEntry } from "@ryco/client-runtime/state/threads";
import { buildOpenDiffSearch } from "../../diffRouteSearch";
import { buildPullRequestLocation } from "../../pullRequestsRoute";
import { useRouter } from "@tanstack/react-router";
import {
  CheckIcon,
  CircleXIcon,
  CornerDownRightIcon,
  CornerUpLeftIcon,
  ExternalLinkIcon,
  InfoIcon,
  MailIcon,
  type LucideIcon,
} from "lucide-react";
import { type CSSProperties, memo, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { cn } from "../../lib/utils";
import { useStore } from "../../store";
import { buildThreadRouteHref, buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useInboxClock } from "../inboxSidebar/useInboxListMotion";
import { deriveProjectMonogram, monogramColorFor } from "../projectMonogram";
import { IntegrationMark } from "./IntegrationMark";
import type { SteeredMessageJoin } from "./MessagesTimeline.logic";
import { SteeredMessageNote } from "./SteeredMessageFrame";
import { TIMELINE_MONOGRAM_CLASS_NAME } from "./TimelineMark";

const RELATION_ICON: Record<InterThreadRelation, LucideIcon> = {
  "delegated-task": CornerUpLeftIcon,
  "delegating-parent": CornerDownRightIcon,
  unlinked: MailIcon,
};

const RELATION_TONE: Record<InterThreadRelation, string> = {
  "delegated-task": "text-teal-600 dark:text-teal-400",
  "delegating-parent": "text-info",
  unlinked: "text-muted-foreground",
};

const RETURN_ICON: Record<DelegationReturnTone, LucideIcon> = {
  success: CheckIcon,
  danger: CircleXIcon,
  muted: InfoIcon,
};

const RETURN_TONE: Record<DelegationReturnTone, string> = {
  success: "text-success",
  danger: "text-destructive",
  muted: "text-muted-foreground",
};

const BODY_TEXT = "timeline-text whitespace-pre-wrap wrap-anywhere text-foreground";
const LINK =
  "inline-flex items-center gap-1 rounded-sm text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/60";

interface KnownThread {
  readonly title: string;
  readonly lineage?: Parameters<typeof interThreadRelationOf>[0]["threadLineage"];
}

/** Title and lineage of each thread this client knows, in order; undefined for the rest. */
function useKnownThreads(
  targets: ReadonlyArray<ScopedThreadRef | null>,
): ReadonlyArray<KnownThread | undefined> {
  return useStore(
    useShallow((state) => {
      return targets.map((ref) =>
        ref === null
          ? undefined
          : state.environmentStateById[ref.environmentId]?.threadShellById[ref.threadId],
      );
    }),
  );
}

function ThreadMonogram(props: { readonly threadId: ThreadId; readonly title: string }) {
  return (
    <span
      aria-hidden
      className={TIMELINE_MONOGRAM_CLASS_NAME}
      style={{ "--mono": monogramColorFor(props.threadId) } as CSSProperties}
    >
      {deriveProjectMonogram(props.title).initials}
    </span>
  );
}

/** Whether a clamped block hides lines; stays true while it is open, so it can close again. */
function useClampOverflow(open: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || open) return;
    const check = () =>
      setOverflows(
        Array.from(element.querySelectorAll<HTMLElement>("[data-clamped]")).some(
          (block) => block.scrollHeight > block.clientHeight + 1,
        ),
      );
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);
  return [ref, overflows] as const;
}

/** A link to another chat that navigates in place (and still opens in a new tab). */
function ThreadLink(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly className?: string;
  readonly diffTurnId?: string | undefined;
  readonly messageId?: string | undefined;
  readonly children: ReactNode;
}) {
  const router = useRouter({ warn: false });
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const search = props.diffTurnId
    ? buildOpenDiffSearch({}, { diffTurnId: TurnId.make(props.diffTurnId) })
    : props.messageId
      ? { messageId: MessageId.make(props.messageId) }
      : undefined;
  const query = props.diffTurnId
    ? "?diff=1&diffTurnId=" + encodeURIComponent(props.diffTurnId)
    : props.messageId
      ? "?messageId=" + encodeURIComponent(props.messageId)
      : "";
  return (
    <a
      className={cn(LINK, props.className)}
      href={buildThreadRouteHref(ref) + query}
      onClick={(event) => {
        if (!router || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) {
          return;
        }
        event.preventDefault();
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
          ...(search ? { search } : {}),
        });
      }}
    >
      {props.children}
      <ExternalLinkIcon aria-hidden className="size-[11px] shrink-0" />
    </a>
  );
}

/** "4m ago", while the pointer is on the message. The clock ticks every second, so only this label re-renders with it. */
function MessageAge(props: { readonly createdAt: string }) {
  const now = useInboxClock();
  return (
    <span
      className="shrink-0 text-muted-foreground/75 opacity-0 transition-opacity duration-200 group-focus-within/ask:opacity-100 group-hover/ask:opacity-100"
      title={new Date(props.createdAt).toLocaleString()}
    >
      {formatRelativeTimeLabel(props.createdAt, now)}
    </span>
  );
}

function ClampedBody(props: { readonly text: string; readonly open: boolean }) {
  return (
    <div data-clamped className={cn(BODY_TEXT, !props.open && "line-clamp-2")}>
      {props.text}
    </div>
  );
}

/** The node supplies turn and reply identifiers. The shell supplies current approvals
 * and the worktree's linked PR. No worker-authored text determines a destination. */
function ReturnedTaskLinks({
  target,
  section,
}: {
  readonly target: ScopedThreadRef;
  readonly section: DelegationReturnSection;
}) {
  const { environmentId, threadId } = target;
  const router = useRouter({ warn: false });
  const summary = useStore((state) =>
    fullThreadEntry(state.environmentStateById[environmentId]?.sidebarThreadSummaryById[threadId]),
  );
  const worktree = useStore((state) =>
    summary?.worktreeId
      ? state.environmentStateById[environmentId]?.worktreeById?.[
          WorktreeId.make(summary.worktreeId)
        ]
      : undefined,
  );
  const number = summary && worktree?.projectId === summary.projectId ? worktree.prNumber : null;
  const review =
    number && summary
      ? buildPullRequestLocation({
          environmentId,
          projectId: summary.projectId,
          number,
          tab: "checks",
        })
      : null;
  return (
    <>
      {section.childTurnId ? (
        <ThreadLink
          environmentId={environmentId}
          threadId={threadId}
          diffTurnId={section.childTurnId}
        >
          Diff
        </ThreadLink>
      ) : null}
      {section.childReplyId ? (
        <ThreadLink
          environmentId={environmentId}
          threadId={threadId}
          messageId={section.childReplyId}
        >
          {section.state === "error"
            ? "Failure details"
            : /^[ \t*#-]*Tests run\b/im.test(section.text)
              ? "Test report"
              : "Full report"}
        </ThreadLink>
      ) : null}
      {review ? (
        <a
          className={LINK}
          href={
            review.to +
            "?" +
            new URLSearchParams(
              Object.entries(review.search).map(([key, value]) => [key, String(value)]),
            )
          }
          onClick={(event) => {
            if (!router || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
              return;
            event.preventDefault();
            void router.navigate(review);
          }}
        >
          PR #{number} checks
        </a>
      ) : null}
      {summary?.hasPendingApprovals || summary?.hasPendingUserInput ? (
        <ThreadLink environmentId={environmentId} threadId={threadId}>
          {summary.hasPendingApprovals ? "Approval needed" : "Answer needed"}
        </ThreadLink>
      ) : null}
    </>
  );
}

export type DelegationReplyHandler = (coordinator: ScopedThreadRef, reportTime: string) => void;

export const InterThreadMessageRow = memo(function InterThreadMessageRow(props: {
  readonly message: { readonly id: string; readonly text: string; readonly createdAt: string };
  readonly inter: InterThreadMessage;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly onReplyToDelegation?: DelegationReplyHandler | undefined;
  /** It arrived just now: it rises in like a message the person sends. */
  readonly entering?: boolean;
  /** It joined a turn that was running. */
  readonly steer?: SteeredMessageJoin | undefined;
}) {
  const { message, inter, environmentId, threadId } = props;
  const sections = inter.kind === "delegation-result" ? inter.sections : [];
  const integration = inter.kind === "integration-message" ? inter.integration : null;
  const senderTargets =
    inter.kind === "agent-message"
      ? [inter.senderThreadId ? scopeThreadRef(environmentId, inter.senderThreadId) : null]
      : sections.map((section) => delegationReturnTarget(environmentId, section));
  const [current, ...senders] = useKnownThreads([
    threadId ? scopeThreadRef(environmentId, threadId) : null,
    ...senderTargets,
  ]);
  const reply = canReplyToDelegation(threadId, sections) ? props.onReplyToDelegation : undefined;
  const [open, setOpen] = useState(false);
  const [clampRef, overflows] = useClampOverflow(open);

  const relation: InterThreadRelation =
    inter.kind === "delegation-result"
      ? "delegated-task"
      : threadId === undefined || inter.kind === "integration-message"
        ? "unlinked"
        : interThreadRelationOf({
            threadId,
            threadLineage: current?.lineage,
            senderThreadId: inter.senderThreadId,
            senderLineage: senders[0]?.lineage,
          });

  let icon: LucideIcon;
  let iconTone: string;
  let senderId: ThreadId | null = null;
  let senderName: string;
  let verb: string;
  let relationLabel: string = INTER_THREAD_COPY.relation[relation];
  if (inter.kind === "integration-message") {
    icon = MailIcon;
    iconTone = "text-foreground";
    senderName = inter.integration.name;
    verb = INTER_THREAD_COPY.verb.unlinked;
    relationLabel = INTER_THREAD_COPY.integration[inter.integration.via];
  } else if (inter.kind === "agent-message") {
    icon = RELATION_ICON[relation];
    iconTone = RELATION_TONE[relation];
    senderId = inter.senderThreadId;
    senderName =
      senderId === null
        ? INTER_THREAD_COPY.unknownSender
        : (senders[0]?.title ?? INTER_THREAD_COPY.unknownThread);
    verb = INTER_THREAD_COPY.verb[relation];
  } else if (sections.length === 1) {
    const tone = delegationReturnTone(sections[0]!);
    icon = RETURN_ICON[tone];
    iconTone = RETURN_TONE[tone];
    senderId = sections[0]!.childThreadId as ThreadId | null;
    senderName = senders[0]?.title ?? INTER_THREAD_COPY.unknownTask;
    verb = delegationReturnVerb(sections[0]!);
  } else {
    const allCompleted = sections.length > 0 && sections.every((s) => s.state === "completed");
    icon = allCompleted ? CheckIcon : CornerUpLeftIcon;
    iconTone = allCompleted ? RETURN_TONE.success : RELATION_TONE["delegated-task"];
    senderName =
      sections.length === 0
        ? INTER_THREAD_COPY.unknownTask
        : delegationReturnsHeadline(sections.length);
    verb = sections.length === 0 ? INTER_THREAD_COPY.verb["delegated-task"] : "";
    if (sections.length > 1) relationLabel = INTER_THREAD_COPY.delegatedTasks;
  }
  const Icon = icon;
  // How the sender relates to this chat; a returned task says how it ended.
  const note =
    sections.length === 1
      ? sections[0]!.state === "completed"
        ? "finished"
        : verb
      : relationLabel;
  const senderKnown = senderId !== null && senders[0] !== undefined;
  const listed = sections.length > 1;
  const bodyText =
    inter.kind !== "delegation-result" || sections.length === 0
      ? message.text
      : sections[0]!.text || INTER_THREAD_COPY.noSummary;

  return (
    <div
      role="group"
      aria-label={verb ? `${senderName} ${verb}` : senderName}
      className="group/ask flex w-full min-w-0 flex-col items-end gap-1.5"
      data-inter-thread-message={inter.kind}
      data-inter-thread-relation={relation}
    >
      <div
        className={cn(
          "flex min-w-0 max-w-[80%] items-center gap-1.5 text-xs leading-[18px] text-muted-foreground",
          props.entering && "timeline-send",
        )}
      >
        <MessageAge createdAt={message.createdAt} />
        {integration ? (
          <IntegrationMark
            integration={integration}
            className={cn("size-3.5 shrink-0", iconTone)}
          />
        ) : (
          <Icon aria-hidden className={cn("size-3.5 shrink-0", iconTone)} />
        )}
        {senderKnown ? <ThreadMonogram threadId={senderId!} title={senderName} /> : null}
        <b className="min-w-0 max-w-full truncate font-semibold text-foreground">{senderName}</b>
        <span className="shrink-0">{note}</span>
      </div>
      <div
        ref={clampRef}
        className={cn(
          "flex min-w-0 max-w-[80%] flex-col gap-1.5 rounded-[20px] px-[15px] py-[9px] ring-1 ring-foreground/16 ring-inset",
          props.entering && "timeline-send",
        )}
      >
        {listed ? (
          <div className="flex min-w-0 flex-col gap-2.5">
            {sections.map((section, index) => (
              <ReturnedTask
                key={JSON.stringify([section.linkedEnvironmentId, section.childThreadId, index])}
                section={section}
                known={senders[index]}
                open={open}
                target={senderTargets[index] ?? null}
              />
            ))}
          </div>
        ) : (
          <ClampedBody text={bodyText} open={open} />
        )}
        {overflows || (!listed && senderKnown) || reply ? (
          <div className="flex flex-wrap gap-x-3.5 gap-y-1">
            {overflows ? (
              <button
                type="button"
                aria-expanded={open}
                className={LINK}
                onClick={() => setOpen((value) => !value)}
              >
                {open ? "Show less" : "Show all"}
              </button>
            ) : null}
            {!listed && senderKnown && senderTargets[0] ? (
              <>
                <ThreadLink environmentId={senderTargets[0].environmentId} threadId={senderId!}>
                  Open {senderName}
                </ThreadLink>
                {sections[0] ? (
                  <ReturnedTaskLinks target={senderTargets[0]} section={sections[0]} />
                ) : null}
              </>
            ) : null}
            {reply && threadId ? (
              <button
                type="button"
                className={cn(LINK, "ml-auto")}
                onClick={() => reply(scopeThreadRef(environmentId, threadId), message.createdAt)}
              >
                Reply to coordinator
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {props.steer ? <SteeredMessageNote join={props.steer} /> : null}
    </div>
  );
});

/** One task of a result that returned several. */
function ReturnedTask(props: {
  readonly section: DelegationReturnSection;
  readonly known: KnownThread | undefined;
  readonly open: boolean;
  readonly target: ScopedThreadRef | null;
}) {
  const { section, known, open, target } = props;
  const tone = delegationReturnTone(section);
  const Icon = RETURN_ICON[tone];
  const childId = section.childThreadId as ThreadId | null;
  const title = known?.title ?? INTER_THREAD_COPY.unknownTask;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Icon aria-hidden className={cn("size-[13px] shrink-0", RETURN_TONE[tone])} />
        {childId !== null && known ? <ThreadMonogram threadId={childId} title={title} /> : null}
        <b className="min-w-0 max-w-full truncate font-semibold text-foreground">{title}</b>
        <span>{delegationReturnVerb(section)}</span>
        {target && known ? (
          <div className="ml-auto flex flex-wrap gap-x-2.5 gap-y-1">
            <ThreadLink environmentId={target.environmentId} threadId={target.threadId}>
              Open
            </ThreadLink>
            <ReturnedTaskLinks target={target} section={section} />
          </div>
        ) : null}
      </div>
      <ClampedBody text={section.text || INTER_THREAD_COPY.noSummary} open={open} />
    </div>
  );
}
