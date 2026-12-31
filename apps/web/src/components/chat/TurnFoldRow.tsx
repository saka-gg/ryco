// FILE: TurnFoldRow.tsx
// Purpose: The line a turn stands under: "Working 12s" while it runs, then "Worked 31s" with
//          what it came to as chips, folding the turn's work away.
// Layer: Web chat timeline row
// Exports: TurnFoldRow, PendingTurnRow, WorkingTimer, TURN_HEADER_CLASS_NAME

import { AppWindowIcon, CircleAlertIcon } from "lucide-react";
import { use, useEffect, useRef, type CSSProperties } from "react";

import { summarizeTurnDiffStats } from "../../lib/turnDiffTree";
import { visibleSecondTicker } from "../../lib/perf/ticker";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { TurnWaitCtx, TurnWaitLine } from "./turnWait";
import { ThinkingLine } from "./WorkChapterRow";
import { deriveTurnResultChips, type TurnResultChip } from "./workChapters.logic";
import { DiffStat, STEP_ICON } from "./workStepParts";

type TurnFold = Extract<MessagesTimelineRow, { kind: "turn-fold" }>;

export const TURN_HEADER_CLASS_NAME =
  "flex min-h-8 w-full flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground";

export function TurnFoldRow(props: {
  row: TurnFold;
  routeThreadKey: string;
  /** The turn settled just now: its chips rise in. */
  entering: boolean;
}) {
  const { row, routeThreadKey } = props;
  const setExpanded = useUiStateStore((store) => store.setThreadTurnFoldExpanded);
  return (
    <div
      className={cn("@container px-1", row.expanded ? "pb-2" : "pb-2.5")}
      data-turn-fold-status={row.status}
    >
      {row.status === "running" ? (
        <WorkingHeader startedAt={row.durationStart} />
      ) : (
        <button
          type="button"
          aria-expanded={row.expanded}
          onClick={() => setExpanded(routeThreadKey, row.foldId, !row.expanded)}
          className={cn(
            TURN_HEADER_CLASS_NAME,
            "group/turn-header cursor-pointer select-none rounded-lg text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
          )}
        >
          <span className="tabular-nums">{row.label ?? "Worked"}</span>
          <DisclosureChevron open={row.expanded} className="size-3" />
          <TurnResultChips row={row} entering={props.entering} />
        </button>
      )}
    </div>
  );
}

/** The header of a turn that has shown nothing yet, over the line that says it thinks. */
export function PendingTurnRow(props: { startedAt: string | null }) {
  const wait = use(TurnWaitCtx);
  return (
    <div className="px-1 pb-[14px]">
      <WorkingHeader startedAt={props.startedAt} />
      {wait === null ? (
        <ThinkingLine className="mt-2" />
      ) : (
        <TurnWaitLine wait={wait} className="mt-2" />
      )}
    </div>
  );
}

function WorkingHeader(props: { startedAt: string | null }) {
  return (
    <div className={TURN_HEADER_CLASS_NAME}>
      <span className="tabular-nums">
        Working
        {props.startedAt ? (
          <>
            {" "}
            <WorkingTimer createdAt={props.startedAt} />
          </>
        ) : null}
      </span>
    </div>
  );
}

function TurnResultChips(props: { row: TurnFold; entering: boolean }) {
  const { diffSummary, entries, results } = props.row;
  const chips = deriveTurnResultChips(
    entries,
    diffSummary && diffSummary.files.length > 0 ? summarizeTurnDiffStats(diffSummary.files) : null,
    results,
  );
  if (chips.length === 0) return null;
  return (
    <span className="ml-auto flex flex-wrap gap-1.5 @max-[480px]:mb-1.5 @max-[480px]:ml-0 @max-[480px]:w-full">
      {chips.map((chip, index) => {
        const Icon =
          chip.kind === "failed"
            ? CircleAlertIcon
            : chip.kind === "page"
              ? AppWindowIcon
              : STEP_ICON[chip.kind === "diff" ? "edit" : chip.kind];
        return (
          <span
            key={chip.kind}
            data-turn-result={chip.kind}
            className={cn(
              "inline-flex h-[25px] items-center gap-1.5 rounded-full px-[9px] text-xs tabular-nums transition-colors duration-200",
              chip.kind === "failed"
                ? "bg-destructive/12 text-destructive"
                : "bg-foreground/5 text-muted-foreground group-hover/turn-header:bg-foreground/9",
              props.entering && "timeline-rise",
            )}
            style={{ "--rise-delay": index } as CSSProperties}
          >
            <Icon aria-hidden className="size-3" />
            <ChipText chip={chip} />
          </span>
        );
      })}
    </span>
  );
}

function ChipText({ chip }: { chip: TurnResultChip }) {
  return chip.kind === "diff" ? (
    <DiffStat additions={chip.additions} deletions={chip.deletions} />
  ) : (
    <span>{chip.text}</span>
  );
}

/** Elapsed time that writes its own text node once a second, without a React commit. */
export function WorkingTimer({ createdAt }: { createdAt: string }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const initialText = formatElapsedSince(createdAt, Date.now());

  useEffect(
    () =>
      visibleSecondTicker.subscribe((nowMs) => {
        if (textRef.current) textRef.current.textContent = formatElapsedSince(createdAt, nowMs);
      }),
    [createdAt],
  );

  return <span ref={textRef}>{initialText}</span>;
}

function formatElapsedSince(startIso: string, nowMs: number): string {
  const startedAtMs = Date.parse(startIso);
  if (!Number.isFinite(startedAtMs)) return "0s";
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  if (elapsedSeconds < 60) return `${elapsedSeconds}s`;
  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}
