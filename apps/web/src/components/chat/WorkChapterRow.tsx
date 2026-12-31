// FILE: WorkChapterRow.tsx
// Purpose: Renders one transcript chapter — a commentary paragraph and the
//          steps (tool calls, reasoning) that followed it. The live chapter
//          shows its paragraph and what runs now, with the finished steps
//          behind one toggle; finished chapters fold to a single line.
//          Nothing here loops: a running step reads by its weight and its
//          ticking seconds, so a long turn costs no frames while it waits.
// Layer: Web chat timeline row
// Exports: WorkChapterRow
// Depends on: workChapters.logic (labels/tallies), the timeline's own entry
//             detail panel (passed in to avoid a circular import).

import {
  BotIcon,
  CircleAlertIcon,
  DotIcon,
  FileTextIcon,
  GlobeIcon,
  PencilIcon,
  SearchIcon,
  SparkleIcon,
  TerminalIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { type EnvironmentId, type ServerProviderSkill } from "@ryco/contracts";

import { isReasoningWorkEntry, reasoningEntryText, type WorkLogEntry } from "../../session-logic";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";
import { visibleSecondTicker } from "../../lib/perf/ticker";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import { DISCLOSURE_CLEANUP_BUFFER_MS, DISCLOSURE_TRANSITION_MS } from "../../lib/disclosureMotion";
import ChatMarkdown from "../ChatMarkdown";
import type { SkillInlineTextSearchHighlight } from "./SkillInlineText";
import { StreamedMessageMarkdown, useStreamedMessageText } from "./StreamedMessageMarkdown";
import {
  chapterExpansionKey,
  chapterStepsExpansionKey,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import {
  CHAPTER_TALLY_KINDS,
  chapterFallbackTitle,
  chapterTitleFromMessage,
  deriveChapterStepDisplay,
  deriveChapterTallies,
  describeTally,
  formatChapterDuration,
  selectCurrentSteps,
  stepOutputTail,
  type ChapterStepDisplay,
  type ChapterStepKind,
  type ChapterTallies,
  type ChapterTallyKind,
} from "./workChapters.logic";

type ChapterRow = Extract<MessagesTimelineRow, { kind: "chapter" }>;

export interface WorkChapterRowProps {
  row: ChapterRow;
  routeThreadKey: string;
  workspaceRoot: string | undefined;
  markdownCwd: string | undefined;
  environmentId: EnvironmentId;
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  searchHighlight: Omit<SkillInlineTextSearchHighlight, "cursor" | "keyPrefix"> | undefined;
  /** Reveal the chapter's streaming message gradually; see `ChatMarkdown`'s `smoothStreaming`. */
  smoothStreaming: boolean;
  /** The timeline's Activity + transcript panel for one tool entry. */
  renderEntryPanel: (entry: WorkLogEntry, panelId: string) => ReactNode;
}

const TALLY_ICON: Record<ChapterTallyKind, LucideIcon> = {
  read: FileTextIcon,
  search: SearchIcon,
  edit: PencilIcon,
  run: TerminalIcon,
  web: GlobeIcon,
  agent: BotIcon,
  tool: WrenchIcon,
};
const STEP_ICON: Record<ChapterStepKind, LucideIcon> = {
  ...TALLY_ICON,
  think: SparkleIcon,
  note: DotIcon,
};

export const WorkChapterRow = memo(function WorkChapterRow(props: WorkChapterRowProps) {
  const { row, routeThreadKey } = props;
  const setExpanded = useUiStateStore((store) => store.setThreadWorkGroupExpanded);
  const live = row.status === "active";
  const open = live || row.expanded;
  const tallies = useMemo(() => deriveChapterTallies(row.entries), [row.entries]);
  const duration = live ? null : formatChapterDuration(row.startedAt, row.endedAt);

  const toggle = (next: boolean) => setExpanded(routeThreadKey, chapterExpansionKey(row.id), next);
  // Only the visible face stays mounted; the other unmounts after its close
  // animation, so a long turn does not keep every chapter's steps rendered.
  const bodyMounted = useMountedWhile(open);
  const foldedMounted = useMountedWhile(!open);

  return (
    <section
      className={row.isLastInTurn ? "pb-3" : "pb-0.5"}
      data-chapter-status={row.status}
      data-chapter-open={open ? "true" : "false"}
      data-message-id={row.message?.id}
    >
      <DisclosureRegion open={!open}>
        {foldedMounted ? (
          <button
            type="button"
            aria-expanded={false}
            onClick={() => toggle(true)}
            className="group/chapter -mx-2 flex min-h-[30px] w-[calc(100%+1rem)] cursor-pointer items-center gap-3 rounded-lg px-2 text-left transition-colors duration-200 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            <ChapterTitle row={row} tallies={tallies} routeThreadKey={routeThreadKey} />
            <ChapterTallyChips tallies={tallies} />
            <span className="w-12 shrink-0 text-right text-[12px] tabular-nums text-muted-foreground/55">
              {duration}
            </span>
          </button>
        ) : null}
      </DisclosureRegion>

      <DisclosureRegion open={open}>
        {bodyMounted ? (
          <ChapterBody
            {...props}
            live={live}
            tallies={tallies}
            duration={duration}
            onFold={live ? undefined : () => toggle(false)}
            onShowAllSteps={() =>
              setExpanded(routeThreadKey, chapterStepsExpansionKey(row.id), !row.stepsExpanded)
            }
          />
        ) : null}
      </DisclosureRegion>
    </section>
  );
});

function ChapterTitle(props: { row: ChapterRow; tallies: ChapterTallies; routeThreadKey: string }) {
  const message = props.row.message;
  // A chapter folds once a newer paragraph follows it; if its own paragraph
  // still streams then, the row holds the text of the last structural change.
  const messageText = useStreamedMessageText(
    props.routeThreadKey,
    message?.streaming ? message.id : null,
    message?.text ?? "",
  );
  const text = message
    ? chapterTitleFromMessage(messageText)
    : chapterFallbackTitle(props.row.entries, props.tallies);
  // Inline code keeps its mono face in the folded line; everything else is prose.
  const parts = text.split(/(`[^`]+`)/);
  return (
    <span
      className={cn(
        "min-w-0 flex-1 truncate text-[13px] leading-5",
        props.row.message ? "text-foreground/78" : "text-muted-foreground/70",
        "transition-colors group-hover/chapter:text-foreground",
      )}
      title={text.replace(/`/g, "")}
    >
      {titleSegments(parts).map(({ offset, part }) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 1 ? (
          <code key={offset} className="font-mono text-[12px]">
            {part.slice(1, -1)}
          </code>
        ) : (
          <span key={offset}>{part}</span>
        ),
      )}
    </span>
  );
}

function ChapterBody(
  props: WorkChapterRowProps & {
    live: boolean;
    tallies: ChapterTallies;
    duration: string | null;
    onFold: (() => void) | undefined;
    onShowAllSteps: () => void;
  },
) {
  const { row, live } = props;
  const current = selectCurrentSteps(row.entries);
  const steps = !live || row.stepsExpanded ? row.entries : current.visible;
  // A failure folded away with the finished steps still says so on their line.
  const hiddenFailures = props.tallies.failed - deriveChapterTallies(current.visible).failed;
  const currentIds = new Set(live ? current.visible.map((entry) => entry.id) : []);

  return (
    <div className="pb-0.5">
      {row.message ? (
        <div className="min-w-0 py-0.5 pr-1">
          <StreamedMessageMarkdown
            routeThreadKey={props.routeThreadKey}
            streamingMessageId={row.message.streaming ? row.message.id : null}
            text={row.message.text}
            cwd={props.markdownCwd}
            environmentId={props.environmentId}
            isStreaming={row.message.streaming}
            smoothStreaming={props.smoothStreaming}
            skills={props.skills}
            searchHighlight={props.searchHighlight}
          />
        </div>
      ) : null}

      {props.onFold ? (
        <StepsToggle
          open
          label={row.entries.length > 0 ? countSteps(row.entries.length) : "Show less"}
          ariaLabel="Fold chapter"
          detail={props.duration}
          onToggle={props.onFold}
        />
      ) : current.hiddenCount > 0 ? (
        <StepsToggle
          open={row.stepsExpanded}
          label={`${countSteps(current.hiddenCount)} done`}
          failed={hiddenFailures}
          onToggle={props.onShowAllSteps}
        />
      ) : null}

      {steps.length > 0 ? (
        <div className="flex flex-col">
          {steps.map((entry) => (
            <ChapterStepRow
              key={entry.id}
              entry={entry}
              workspaceRoot={props.workspaceRoot}
              routeThreadKey={props.routeThreadKey}
              markdownCwd={props.markdownCwd}
              environmentId={props.environmentId}
              current={currentIds.has(entry.id)}
              renderEntryPanel={props.renderEntryPanel}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

const countSteps = (count: number) => `${count} ${count === 1 ? "step" : "steps"}`;

/** The line over a chapter's steps: how many there are, and the way to open or fold them. */
function StepsToggle(props: {
  open: boolean;
  label: string;
  ariaLabel?: string;
  failed?: number;
  detail?: string | null;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={props.open}
      aria-label={props.ariaLabel}
      onClick={props.onToggle}
      className="-mx-2 flex h-[30px] w-[calc(100%+1rem)] cursor-pointer items-center gap-1.5 rounded-lg px-2 text-left text-[13px] text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      {props.label}
      {props.failed ? (
        <span className="text-destructive-foreground/90">{`· ${props.failed} failed`}</span>
      ) : null}
      <DisclosureChevron open={props.open} className="size-3" />
      {props.detail ? (
        <span className="ml-auto text-[12px] tabular-nums text-muted-foreground/55">
          {props.detail}
        </span>
      ) : null}
    </button>
  );
}

/** Title pieces keyed by their character offset (stable, unlike array indexes). */
function titleSegments(parts: ReadonlyArray<string>): Array<{ offset: number; part: string }> {
  let offset = 0;
  return parts.map((part) => {
    const segment = { offset, part };
    offset += part.length;
    return segment;
  });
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

const ChapterTallyChips = memo(function ChapterTallyChips(props: { tallies: ChapterTallies }) {
  const { tallies } = props;
  const kinds = CHAPTER_TALLY_KINDS.filter((kind) => tallies.counts[kind] > 0);
  if (kinds.length === 0 && tallies.failed === 0 && !tallies.hasDiff) {
    return null;
  }
  return (
    <span className="flex shrink-0 items-center gap-3 text-[12px] tabular-nums text-muted-foreground/55">
      {kinds.map((kind) => {
        const Icon = TALLY_ICON[kind];
        const count = tallies.counts[kind];
        return (
          <span
            key={kind}
            className="inline-flex items-center gap-1"
            title={describeTally(kind, count)}
          >
            <Icon aria-hidden className="size-3 opacity-85" />
            {count}
          </span>
        );
      })}
      {tallies.failed > 0 ? (
        <span
          className="inline-flex items-center gap-1 text-destructive-foreground/90"
          title={`${tallies.failed} failed`}
        >
          <CircleAlertIcon aria-hidden className="size-3" />
          {tallies.failed}
        </span>
      ) : null}
      {tallies.hasDiff ? (
        <span className="inline-flex items-center gap-1">
          <span className="text-success">+{tallies.additions}</span>
          {tallies.deletions > 0 ? (
            <span className="text-destructive">−{tallies.deletions}</span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
});

// ---------------------------------------------------------------------------
// Step rows
// ---------------------------------------------------------------------------

const ChapterStepRow = memo(function ChapterStepRow(props: {
  entry: WorkLogEntry;
  workspaceRoot: string | undefined;
  routeThreadKey: string;
  markdownCwd: string | undefined;
  environmentId: EnvironmentId;
  /** What the live chapter keeps in view: a command here also shows the end of its output. */
  current: boolean;
  renderEntryPanel: (entry: WorkLogEntry, panelId: string) => ReactNode;
}) {
  const { entry, routeThreadKey } = props;
  const display = deriveChapterStepDisplay(entry, props.workspaceRoot);
  const stored = useUiStateStore(
    (store) => store.threadWorkEntryExpandedById[routeThreadKey]?.[entry.id],
  );
  const setExpanded = useUiStateStore((store) => store.setThreadWorkEntryExpanded);
  const isOpen = stored ?? false;
  const panelId = `chapter-step-panel:${entry.id}`;
  const keepPanelMounted = useMountedWhile(isOpen);

  const toggle = () => setExpanded(routeThreadKey, entry.id, !isOpen);
  const reasoning = isReasoningWorkEntry(entry);
  const outputTail =
    props.current && display.kind === "run" && !isOpen ? stepOutputTail(entry) : null;

  return (
    <div data-chapter-step-kind={display.kind} data-chapter-step-status={display.status}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        }}
        className="group/step -mx-2 flex min-h-[30px] w-[calc(100%+1rem)] cursor-pointer items-center gap-2.5 rounded-lg px-2 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 hover:bg-accent/50"
        title={
          entry.rawCommand ??
          entry.command ??
          (entry.changedFiles && entry.changedFiles.length > 0
            ? entry.changedFiles.join("\n")
            : undefined)
        }
      >
        <StepIcon kind={display.kind} status={display.status} />
        <StepLabel display={display} />
        <StepMeta display={display} />
      </div>
      <DisclosureRegion open={isOpen} contentClassName="min-w-0 pl-[26px]">
        {keepPanelMounted ? (
          reasoning ? (
            <div id={panelId} className="pt-1 pb-2 text-[13px] text-muted-foreground/80">
              <ChatMarkdown
                text={reasoningEntryText(entry) || "_No reasoning text was shared._"}
                cwd={props.markdownCwd}
                environmentId={props.environmentId}
                isStreaming={!entry.completed}
              />
            </div>
          ) : (
            props.renderEntryPanel(entry, panelId)
          )
        ) : null}
      </DisclosureRegion>
      {outputTail !== null ? (
        <pre
          data-chapter-step-output="true"
          className="mt-0.5 mb-1.5 ml-[26px] overflow-hidden rounded-lg bg-muted/40 px-3 py-2 font-mono text-[12px] leading-5 text-muted-foreground"
        >
          {outputTail.split("\n").map((line, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a window over the output's end
            <span key={index} className="block truncate">
              {line}
            </span>
          ))}
        </pre>
      ) : null}
    </div>
  );
});

function StepLabel(props: { display: ChapterStepDisplay }) {
  const { display } = props;
  const running = display.status === "running";
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden whitespace-nowrap">
      <span
        className={cn(
          "shrink-0",
          running ? "font-medium text-foreground" : "text-muted-foreground/80",
        )}
      >
        {display.verb}
      </span>
      {display.target ? (
        <span
          className={cn(
            "min-w-0 truncate",
            display.kind === "think"
              ? "text-[12px] text-muted-foreground/50"
              : display.targetIsCode
                ? cn(
                    "font-mono text-[12px]",
                    running ? "text-foreground/85" : "text-muted-foreground",
                  )
                : running
                  ? "text-foreground/85"
                  : "text-muted-foreground",
          )}
        >
          {display.target}
        </span>
      ) : null}
    </span>
  );
}

function StepMeta(props: { display: ChapterStepDisplay }) {
  const { meta } = props.display;
  if (!meta) return null;
  return (
    <span
      className={cn(
        "shrink-0 pl-3 text-[12px] tabular-nums text-muted-foreground/55",
        meta.type === "text" && meta.failed && "text-destructive-foreground/90",
      )}
    >
      {meta.type === "diff" ? (
        <>
          <span className="text-success">+{meta.additions}</span>
          {meta.deletions > 0 ? (
            <span className="ml-1.5 text-destructive">−{meta.deletions}</span>
          ) : null}
        </>
      ) : meta.type === "live" ? (
        <LiveElapsed startedAt={meta.startedAt} />
      ) : (
        meta.text
      )}
    </span>
  );
}

/** What kind of step it is; white while it runs, an alert once it failed. */
function StepIcon(props: Pick<ChapterStepDisplay, "kind" | "status">) {
  const { kind, status } = props;
  const failed = status === "failed";
  const Icon = failed ? CircleAlertIcon : STEP_ICON[kind];
  return (
    <span
      role="img"
      aria-label={failed ? "Failed" : status === "running" ? "Running" : "Completed"}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center",
        failed
          ? "text-destructive-foreground"
          : status === "running"
            ? "text-foreground"
            : "text-muted-foreground/70",
      )}
    >
      <Icon aria-hidden className="size-3.5" />
    </span>
  );
}

/** Self-ticking elapsed label; writes its own text node once a second. */
function LiveElapsed({ startedAt }: { startedAt: string }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const format = (nowMs: number) => {
    const start = Date.parse(startedAt);
    if (!Number.isFinite(start)) return "";
    const seconds = Math.max(0, Math.floor((nowMs - start) / 1000));
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  };
  useEffect(
    () =>
      visibleSecondTicker.subscribe((nowMs) => {
        if (textRef.current) textRef.current.textContent = format(nowMs);
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- format closes over startedAt only
    [startedAt],
  );
  return <span ref={textRef}>{format(Date.now())}</span>;
}
