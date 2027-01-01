// FILE: ContextCompactionRow.tsx
// Purpose: The chat's context being compacted, as the turn's live line, and then the mark it
//          leaves: how far it shrank, and what the summary kept.
// Layer: Chat timeline
// Exports: ContextCompactionRow

import { readContextCompactionDetails } from "@ryco/client-runtime/state/session";
import type { EnvironmentId } from "@ryco/contracts";
import { memo, useEffect, useId, useRef, useState } from "react";

import { isReducedMotionEffective } from "~/themes/appearancePreferences";
import { cn } from "~/lib/utils";
import { formatSubagentTokenCount } from "../../threadWorkspaceViewModel";
import ChatMarkdown from "../ChatMarkdown";
import { DisclosureChevron, DisclosureRegion } from "../ui/Disclosure";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { TIMELINE_MARK_CLASS_NAME, TIMELINE_MARK_STRONG_CLASS_NAME } from "./TimelineMark";

type CompactionRow = Extract<MessagesTimelineRow, { kind: "context-compaction" }>;

/** The ring before a compaction: a chat is compacted when its context is about full. */
const FULL_CONTEXT = 0.92;
const RING_LENGTH = 37.7;
/** The numbers run down for this long once the compaction is through. */
const COUNT_DOWN_MS = 1_500;

/** "184k": a context is counted in thousands. */
const tokens = (count: number) =>
  count < 1_000 || count >= 1_000_000
    ? formatSubagentTokenCount(count)
    : `${Math.round(count / 1_000)}k`;
const ringOffset = (filled: number) => RING_LENGTH * (1 - filled);

export const ContextCompactionRow = memo(function ContextCompactionRow(props: {
  row: CompactionRow;
  /** It stands as far from the next turn as two turns do from each other. */
  betweenTurns?: boolean;
  /** When it happened, in the reader's own time format. */
  timestamp: string;
  markdownCwd: string | undefined;
  environmentId: EnvironmentId;
}) {
  const { live, marker } = props.row;
  const details = readContextCompactionDetails(marker.compaction);
  const before = details?.tokensBefore ?? null;
  const after = details?.tokensAfter ?? null;
  // Seen while it ran, a compaction that knows both sizes counts down to the new one.
  const [wasLive, setWasLive] = useState(live);
  const [counted, setCounted] = useState(false);
  if (live && !wasLive) setWasLive(true);
  if (live && counted) setCounted(false);
  const counts =
    wasLive &&
    !live &&
    !counted &&
    marker.state === "compacted" &&
    before !== null &&
    after !== null &&
    !isReducedMotionEffective();

  return (
    <div
      // Inside the row, so a compaction folds away with its turn, room and all.
      className={cn("px-1", props.betweenTurns ? "pb-[26px]" : "pb-[14px]")}
      data-context-compaction={live ? "compacting" : marker.state}
      title={props.timestamp}
    >
      {live || counts ? (
        <CompactingLine
          before={before}
          after={counts ? after : null}
          onCounted={() => setCounted(true)}
        />
      ) : marker.state === "failed" ? (
        <div className={TIMELINE_MARK_CLASS_NAME}>
          <ContextRing filled={FULL_CONTEXT} />
          <span className="min-w-0 truncate">{marker.label}</span>
        </div>
      ) : (
        <CompactedMark {...props} before={before} after={after} />
      )}
    </div>
  );
});

function ContextRing(props: { readonly filled: number }) {
  return (
    <span aria-hidden className="grid size-4 shrink-0 place-items-center">
      <svg viewBox="0 0 16 16" className="size-3.5 -rotate-90 fill-none" strokeWidth={2.5}>
        <circle cx="8" cy="8" r="6" className="stroke-foreground/14" />
        <circle
          cx="8"
          cy="8"
          r="6"
          stroke="currentColor"
          strokeLinecap="round"
          strokeDasharray={RING_LENGTH}
          strokeDashoffset={ringOffset(props.filled)}
        />
      </svg>
    </span>
  );
}

function CompactingLine(props: {
  readonly before: number | null;
  /** Set once the compaction is through: the line counts down to it. */
  readonly after: number | null;
  readonly onCounted: () => void;
}) {
  const { before, after, onCounted } = props;
  const lineRef = useRef<HTMLDivElement>(null);
  const finish = useRef(onCounted);
  useEffect(() => {
    finish.current = onCounted;
  });
  useEffect(() => {
    if (before === null || after === null) return;
    const ring = lineRef.current?.querySelector("circle:last-child");
    const count = lineRef.current?.querySelector("[data-compaction-count]");
    const emptied = Math.min(1, after / Math.max(1, before));
    const startedAt = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const elapsed = Math.min(1, Math.max(0, now - startedAt) / COUNT_DOWN_MS);
      const done = 1 - (1 - elapsed) ** 3;
      ring?.setAttribute(
        "stroke-dashoffset",
        String(ringOffset(FULL_CONTEXT * (1 - done * (1 - emptied)))),
      );
      if (count) count.textContent = tokens(Math.round(before + (after - before) * done));
      if (elapsed < 1) frame = requestAnimationFrame(step);
      else finish.current();
    });
    return () => cancelAnimationFrame(frame);
  }, [before, after]);
  return (
    <div
      ref={lineRef}
      role="status"
      className="timeline-shimmer flex w-fit max-w-full items-center gap-1.5 py-0.5 text-[13px] leading-5 text-foreground/46"
    >
      <ContextRing filled={FULL_CONTEXT} />
      <span className="min-w-0 truncate">Compacting the chat</span>
      {before === null ? null : (
        <span data-compaction-count className="tabular-nums">
          {tokens(before)}
        </span>
      )}
    </div>
  );
}

function CompactedMark(props: {
  row: CompactionRow;
  before: number | null;
  after: number | null;
  markdownCwd: string | undefined;
  environmentId: EnvironmentId;
}) {
  const { before, after } = props;
  const { marker } = props.row;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const summary = readContextCompactionDetails(marker.compaction)?.summary ?? null;
  const emptied = before && after !== null ? Math.min(1, after / before) : 0.17;
  const size =
    before !== null && after !== null
      ? `${tokens(before)} to ${tokens(after)} tokens`
      : before !== null
        ? `from ${tokens(before)} tokens`
        : after !== null
          ? `to ${tokens(after)} tokens`
          : null;
  const line = (
    <>
      <ContextRing filled={FULL_CONTEXT * emptied} />
      <span className={cn("shrink-0", TIMELINE_MARK_STRONG_CLASS_NAME)}>Chat compacted</span>
      {size ? <span className="min-w-0 truncate tabular-nums">{size}</span> : null}
    </>
  );
  if (summary === null) return <div className={TIMELINE_MARK_CLASS_NAME}>{line}</div>;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          TIMELINE_MARK_CLASS_NAME,
          "cursor-pointer rounded-sm transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        )}
      >
        {line}
        <DisclosureChevron open={open} />
      </button>
      <DisclosureRegion open={open} still>
        <div
          id={panelId}
          className="mt-2 ml-[22px] max-h-80 overflow-y-auto text-[13px] leading-5 text-muted-foreground"
        >
          <p className="mb-1">What the agent kept of the chat so far:</p>
          {open ? (
            <ChatMarkdown
              text={summary}
              cwd={props.markdownCwd}
              environmentId={props.environmentId}
            />
          ) : null}
        </div>
      </DisclosureRegion>
    </>
  );
}
