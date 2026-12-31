// FILE: WorkChapterRow.tsx
// Purpose: Renders one transcript chapter: a commentary paragraph and the steps (tool calls,
//          reasoning) that followed it. Finished calls read as one line that opens onto the
//          list of them; under the live chapter, a line for each call that still runs.
//          The last live line shimmers. It is the only thing in the transcript that draws
//          while a turn waits, in 20 steps a second, and it rests under reduced motion.
// Layer: Web chat timeline row
// Exports: WorkChapterRow, ThinkingLine
// Depends on: workChapters.logic (labels/layout), ChapterStepDetail (an opened step).

import { CircleAlertIcon, LayersIcon } from "lucide-react";
import { memo, use, useEffect, useState } from "react";
import { type EnvironmentId, type ServerProviderSkill } from "@ryco/contracts";

import { isReasoningWorkEntry, reasoningEntryText, type WorkLogEntry } from "../../session-logic";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import { DISCLOSURE_CLEANUP_BUFFER_MS, DISCLOSURE_TRANSITION_MS } from "../../lib/disclosureMotion";
import ChatMarkdown from "../ChatMarkdown";
import { ChapterStepDetail } from "./ChapterStepDetail";
import type { SkillInlineTextSearchHighlight } from "./SkillInlineText";
import { StreamedMessageMarkdown } from "./StreamedMessageMarkdown";
import type { StreamRevealLedger } from "./streamReveal";
import type { TurnFoldMotionKind } from "./turnFoldMotion";
import { TailLine, TurnTail, TurnWaitCtx, TurnWaitLine } from "./turnWait";
import { TurnWorkFold } from "./TurnWorkFold";
import { chapterStepsExpansionKey, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  deriveChapterStepDisplay,
  layoutChapterSteps,
  type ChapterStepDisplay,
  type ChapterStepItem,
} from "./workChapters.logic";
import { formatWorkEntryElapsed } from "./workEntryActivity";
import { DiffStat, STEP_ICON, STEP_LINE_CLASS_NAME } from "./workStepParts";

type ChapterRow = Extract<MessagesTimelineRow, { kind: "chapter" }>;

export interface WorkChapterRowProps {
  row: ChapterRow;
  routeThreadKey: string;
  workspaceRoot: string | undefined;
  markdownCwd: string | undefined;
  environmentId: EnvironmentId;
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  searchHighlight: Omit<SkillInlineTextSearchHighlight, "cursor" | "keyPrefix"> | undefined;
  revealLedger: StreamRevealLedger;
  /** The turn's fold is opening onto this chapter, or closing over it. */
  foldMotion: TurnFoldMotionKind | null;
}

/** How long a finished paragraph is the newest thing before its turn reads as thinking. */
const QUIET_AFTER_TEXT_MS = 1_000;

export const WorkChapterRow = memo(function WorkChapterRow(props: WorkChapterRowProps) {
  return (
    <TurnWorkFold motion={props.foldMotion}>
      <Chapter {...props} />
    </TurnWorkFold>
  );
});

function Chapter(props: WorkChapterRowProps) {
  const { row } = props;
  const { message } = row;
  const live = row.status === "active";
  const layout = layoutChapterSteps(row.entries, {
    live,
    turnSettled: row.turnSettled,
    textAt: message ? (message.completedAt ?? message.createdAt) : null,
  });
  const stepProps = {
    workspaceRoot: props.workspaceRoot,
    routeThreadKey: props.routeThreadKey,
    markdownCwd: props.markdownCwd,
    environmentId: props.environmentId,
  };
  const textLeads = live && layout.live.length === 0 && !layout.thinking && message !== null;
  // The reader decides: whatever ran, the turn stands still until they do.
  const wait = use(TurnWaitCtx);

  return (
    <section className="px-1" data-chapter-status={row.status} data-message-id={message?.id}>
      {message ? (
        <div className="min-w-0 pb-[14px]">
          <StreamedMessageMarkdown
            routeThreadKey={props.routeThreadKey}
            message={message}
            text={message.text}
            cwd={props.markdownCwd}
            environmentId={props.environmentId}
            isStreaming={message.streaming}
            revealLedger={props.revealLedger}
            skills={props.skills}
            searchHighlight={props.searchHighlight}
          />
        </div>
      ) : null}

      {layout.items.length > 0 ? (
        <div className="flex flex-col gap-[14px] pb-[14px]">
          {layout.items.map((item) =>
            item.type === "step" ? (
              <ChapterStepRow key={item.entry.id} entry={item.entry} {...stepProps} />
            ) : (
              <ChapterStepGroup
                key={item.id}
                item={item}
                expansionKey={chapterStepsExpansionKey(row.id)}
                open={row.stepsExpanded}
                {...stepProps}
              />
            ),
          )}
        </div>
      ) : null}

      {live && wait !== null && !message?.streaming ? (
        <div className="pb-[14px]">
          <TurnWaitLine wait={wait} />
        </div>
      ) : layout.live.length > 0 ? (
        <div className="flex flex-col gap-1.5 pb-[14px]" data-chapter-live-steps="true">
          {layout.live.map((entry, index) => (
            <ChapterStepRow
              key={entry.id}
              entry={entry}
              live
              shimmers={index === layout.live.length - 1}
              {...stepProps}
            />
          ))}
        </div>
      ) : layout.thinking ? (
        <div className="pb-[14px]">
          {layout.thought && reasoningEntryText(layout.thought) ? (
            <ChapterStepRow
              key={layout.thought.id}
              entry={layout.thought}
              live
              shimmers
              {...stepProps}
            />
          ) : row.tail ? (
            <TurnTail tail={row.tail} />
          ) : (
            <ThinkingLine />
          )}
        </div>
      ) : textLeads && !message.streaming ? (
        <QuietThinkingLine key={message.id} />
      ) : null}
    </section>
  );
}

/** What the turn does when no call runs. */
export function ThinkingLine(props: { className?: string | undefined }) {
  return (
    <TailLine working className={props.className}>
      Thinking
    </TailLine>
  );
}

/** The thinking line under a finished paragraph, unless something follows it soon. */
function QuietThinkingLine() {
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    const timeout = window.setTimeout(() => setQuiet(true), QUIET_AFTER_TEXT_MS);
    return () => window.clearTimeout(timeout);
  }, []);
  return quiet ? (
    <div className="pb-[14px]">
      <ThinkingLine />
    </div>
  ) : null;
}

/** True while `open`, and for the length of the close animation after. */
function useMountedWhile(open: boolean): boolean {
  const [lingering, setLingering] = useState(open);
  // Opening mounts immediately (derived during render); closing keeps the
  // content until the collapse animation has finished.
  if (open && !lingering) {
    setLingering(true);
  }
  useEffect(() => {
    if (open) return;
    const timeout = window.setTimeout(
      () => setLingering(false),
      DISCLOSURE_TRANSITION_MS + DISCLOSURE_CLEANUP_BUFFER_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [open]);
  return open || lingering;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

type StepProps = Pick<
  WorkChapterRowProps,
  "workspaceRoot" | "routeThreadKey" | "markdownCwd" | "environmentId"
>;

/** Finished steps as one line ("Read 3 files, ran 1 command") over the branch that lists them. */
function ChapterStepGroup(
  props: StepProps & {
    item: Extract<ChapterStepItem, { type: "group" }>;
    expansionKey: string;
    open: boolean;
  },
) {
  const { item, expansionKey, open, ...stepProps } = props;
  const { summary } = item;
  const setExpanded = useUiStateStore((store) => store.setThreadWorkGroupExpanded);
  const listMounted = useMountedWhile(open);
  const Icon = summary.kind === null ? LayersIcon : STEP_ICON[summary.kind];
  return (
    <div data-chapter-step-group="true">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setExpanded(props.routeThreadKey, expansionKey, !open)}
        className={cn(STEP_LINE_CLASS_NAME, "py-0.5")}
      >
        <span className="grid size-4 shrink-0 place-items-center">
          <Icon aria-hidden className="size-3.5" />
        </span>
        <span className="min-w-0 truncate">
          {summary.text}
          {summary.failed > 0 ? (
            <>
              {", "}
              <span className="text-destructive">{summary.failed} failed</span>
            </>
          ) : null}
        </span>
        <DisclosureChevron open={open} />
      </button>
      <DisclosureRegion open={open} still>
        {listMounted ? (
          <div className="step-branches flex flex-col gap-[14px] pt-[14px] pl-5">
            {item.entries.map((entry) => (
              <ChapterStepRow key={entry.id} entry={entry} {...stepProps} />
            ))}
          </div>
        ) : null}
      </DisclosureRegion>
    </div>
  );
}

const ChapterStepRow = memo(function ChapterStepRow(
  props: StepProps & {
    entry: WorkLogEntry;
    /** One of the turn's last lines: what it does now, or what just failed. */
    live?: boolean;
    shimmers?: boolean;
  },
) {
  const { entry, routeThreadKey, live = false } = props;
  const display = deriveChapterStepDisplay(entry, props.workspaceRoot);
  const isOpen = useUiStateStore(
    (store) => store.threadWorkEntryExpandedById[routeThreadKey]?.[entry.id] ?? false,
  );
  const setExpanded = useUiStateStore((store) => store.setThreadWorkEntryExpanded);
  const panelId = `chapter-step-panel:${entry.id}`;
  const keepPanelMounted = useMountedWhile(isOpen);
  const thinksNow = live && display.kind === "think";

  return (
    <div data-chapter-step-kind={display.kind} data-chapter-step-status={display.status}>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={() => setExpanded(routeThreadKey, entry.id, !isOpen)}
        className={cn(STEP_LINE_CLASS_NAME, live && "group/live-step py-0.5")}
        title={stepTitle(entry)}
      >
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5",
            props.shimmers && display.status === "running" && "timeline-shimmer",
          )}
        >
          {thinksNow ? "Thinking" : <StepLine display={display} />}
        </span>
        <DisclosureChevron
          open={isOpen}
          className={
            live && !isOpen
              ? "opacity-0 group-hover/live-step:opacity-100 group-focus-visible/live-step:opacity-100"
              : undefined
          }
        />
      </button>
      <DisclosureRegion open={isOpen} still contentClassName="min-w-0 pl-[22px]">
        {keepPanelMounted ? (
          isReasoningWorkEntry(entry) ? (
            <div id={panelId} className="pt-2 text-[13px] text-muted-foreground/80">
              <ChatMarkdown
                text={reasoningEntryText(entry) || "_No reasoning text was shared._"}
                cwd={props.markdownCwd}
                environmentId={props.environmentId}
                isStreaming={!entry.completed}
              />
            </div>
          ) : (
            <ChapterStepDetail
              id={panelId}
              entry={entry}
              routeThreadKey={routeThreadKey}
              environmentId={props.environmentId}
            />
          )
        ) : null}
      </DisclosureRegion>
    </div>
  );
});

/** On hover: the whole command or paths, and how long the call took. */
function stepTitle(entry: WorkLogEntry): string | undefined {
  const elapsed = isReasoningWorkEntry(entry) ? null : formatWorkEntryElapsed(entry);
  const lines = [
    entry.rawCommand ?? entry.command ?? entry.changedFiles?.join("\n"),
    elapsed ? `Took ${elapsed}` : null,
  ].filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** "Edited chat/Row.tsx +3 −1", "Ran vitest run · Failed · exit 1". */
function StepLine(props: { display: ChapterStepDisplay }) {
  const { kind, status, verb, target, meta } = props.display;
  const Icon = STEP_ICON[kind];
  return (
    <>
      <span
        role="img"
        aria-label={status === "failed" ? "Failed" : status === "running" ? "Running" : "Completed"}
        className="grid size-4 shrink-0 place-items-center"
      >
        {kind === "note" && status === "failed" ? (
          <CircleAlertIcon aria-hidden className="size-3.5 text-destructive" />
        ) : (
          <Icon aria-hidden className="size-3.5" />
        )}
      </span>
      <span className="flex min-w-0 whitespace-pre tabular-nums">
        <span className="min-w-0 truncate">{target ? `${verb} ${target}` : verb}</span>
        {meta?.type === "diff" ? (
          <span className="shrink-0">
            {" "}
            <DiffStat additions={meta.additions} deletions={meta.deletions} />
          </span>
        ) : meta?.type === "declined" ? (
          <span className="shrink-0 text-destructive"> · You said no</span>
        ) : meta?.type === "failed" ? (
          <span className="shrink-0 text-destructive">
            {meta.exitCode === null ? " · Failed" : ` · Failed · exit ${meta.exitCode}`}
          </span>
        ) : null}
      </span>
    </>
  );
}
