import {
  collectTurnHtmlRenders,
  deriveLiveThought,
  deriveReadableCommandDisplay,
  deriveTerminalAssistantMessageIds,
  formatDuration,
  isBlankSettledReply,
  isHtmlRenderOnlyMessage,
  isLiveWorkStep,
  placeRepliesAfterHtmlRenders,
  summarizeToolCallGroup,
  type HtmlRenderAttachment,
  type ToolCallGroupSummary,
  type TimelineEntry,
  type WorkLogEntry,
} from "@ryco/client-runtime/state/session";
import type { ChatMessage } from "@ryco/client-runtime/state/threads";
import type { MessageId } from "@ryco/contracts";

// Collapses consecutive activity into one foldable row.
//
// Before this, every work entry rendered as a single line of mono text showing
// only `entry.entry.label` — so a turn that ran a command and three tools read
// as "Command run / Tool call / Tool call / Tool call", four lines carrying no
// command, no file, no duration and no exit status, with nothing to expand.
// Everything below already existed on `WorkLogEntry` and was dropped on the
// floor.
//
// This is a mobile-shaped port rather than a hoist of web's `deriveTurnFolds`.
// That function returns a `Map<string, TurnFold>` keyed for web's
// `MessagesTimelineRow` pipeline, which mobile does not have — mobile feeds
// `TimelineEntry[]` straight to LegendList. The wording, the grouping key
// (`turnId`) and the running/settled split are kept identical so the two
// clients describe the same turn the same way.

export type ActivityTone = WorkLogEntry["tone"];

export interface ActivityRow {
  readonly id: string;
  readonly heading: string;
  readonly detail: string | null;
  /** Command preview, already trimmed to one line. */
  readonly command: string | null;
  readonly output: string | null;
  /**
   * Set when the thread window sent this activity's payload as a preview:
   * `output` is cut short, and the full payload is read when the row opens.
   */
  readonly outputPreviewActivityId: string | null;
  /** The stored payload size the preview announced; a grown payload is read again. */
  readonly outputPreviewBytes: number | null;
  readonly exitCode: number | null;
  readonly changedFiles: ReadonlyArray<string>;
  readonly tone: ActivityTone;
  /** False while the activity is still running. */
  readonly completed: boolean;
  /** It set another agent working. */
  readonly agentTask?: true;
}

/** The agent's latest thought, as a gray line among a working fold's rows. */
export interface ActivityFoldThought {
  /** One line, from the shared reading of the newest reasoning (`deriveLiveThought`). */
  readonly text: string;
  /** The running step the line sits above; null when none runs after it, so it closes the rows. */
  readonly beforeRowId: string | null;
}

export interface ActivityFold {
  readonly kind: "activity-fold";
  readonly id: string;
  readonly turnId: string | null;
  readonly status: "running" | "settled";
  /**
   * "Working…" while live. Once settled, what the work was ("Read 3 files · ran 2 commands",
   * web's tool-group recap) or, when a failure or a note is among it, "Worked for 12s".
   */
  readonly label: string;
  /** The parts of a recap ("Read 3 files", "ran 2 commands"), when the label has several. */
  readonly labelParts?: ReadonlyArray<string>;
  /** How long a settled fold that reads as a recap took ("12s"); its label says the rest. */
  readonly durationLabel: string | null;
  readonly rows: ReadonlyArray<ActivityRow>;
  readonly expanded: boolean;
  /**
   * Only on the work the agent is doing now: the running turn's fold when it is the feed's last
   * row (an earlier fold of the turn, or one a reply already follows, is past work).
   */
  readonly liveThought: ActivityFoldThought | null;
}

/** One of a turn's HTML renders, as the turn's reply lists it. */
export interface TurnHtmlRender extends HtmlRenderAttachment {
  /** The message that carries the page. */
  readonly messageId: MessageId;
}

export interface TimelineEntryRow {
  readonly kind: "entry";
  readonly id: string;
  readonly entry: TimelineEntry;
  /**
   * On a turn's settled reply: the pages the turn published above it, which
   * the reply lists at its foot.
   */
  readonly turnHtmlRenders?: ReadonlyArray<TurnHtmlRender>;
  /**
   * On a turn's last page: the turn's blank reply, which has no row of its own (the page stands
   * in for it), so the page offers what that reply offers, such as "Fork from here".
   */
  readonly forkReply?: ChatMessage;
}

export type ThreadTimelineRow = TimelineEntryRow | ActivityFold;

const PART_SEPARATOR = " · ";

/**
 * Web's recap ("Read 3 files, Ran 2 commands") for one quiet phone line: "Read 3 files · ran 2
 * commands".
 */
function foldRecapParts(summary: ToolCallGroupSummary): ReadonlyArray<string> {
  return summary.parts.map((part, index) =>
    index === 0 ? part.label : `${part.label.charAt(0).toLowerCase()}${part.label.slice(1)}`,
  );
}

/** More than a phone's line holds; a step's own heading can be a whole script. */
const LONGEST_HEADING = 72;

/**
 * A lone step's heading ("Ran cd app && python3 - <<'EOF' …") from the whole of it to its first
 * word: each ends after a word or a folder of a path, and never on a bare operator or a heredoc's
 * marker, which say nothing without what follows.
 */
function headingsToFit(heading: string): ReadonlyArray<string> {
  const cuts = new Set<string>();
  for (const { index, 0: boundary } of heading.matchAll(/\s+|(?<=\w)\//g)) {
    if (index >= LONGEST_HEADING) break;
    const kept = heading
      .slice(0, boundary === "/" ? index + 1 : index)
      .replace(/(?:\s+(?:<<\S*|\d*[<>]+|[^\p{L}\p{N}\s]+)|[<>|&;]+)+$/u, "");
    if (kept !== "") cuts.add(`${kept}…`);
  }
  const shorter = [...cuts].toReversed();
  return heading.length <= LONGEST_HEADING || shorter.length === 0
    ? [heading, ...shorter]
    : shorter;
}

/**
 * What the fold's line may say, longest first, for a list that shows the first that fits: whole
 * parts leave from the end, where the shared summary has the least telling ones, and then a lone
 * step's heading gets shorter.
 */
export function foldLabelsToFit({
  label,
  labelParts = [label],
  rows,
}: Pick<ActivityFold, "label" | "labelParts" | "rows">): ReadonlyArray<string> {
  const [first = label] = labelParts;
  const headings = rows.some(({ heading }) => heading === first) ? headingsToFit(first) : [first];
  if (headings[0] !== first) return headings;
  const longer = labelParts
    .slice(1)
    .map((_, index) => labelParts.slice(0, labelParts.length - index).join(PART_SEPARATOR));
  return [...longer, ...headings];
}

/** A single step's own heading ("Read README.md"); not the generic "Tool call" fallback. */
function loneStepHeading(tools: ReadonlyArray<WorkLogEntry>): string | null {
  const [only] = tools;
  if (only === undefined || tools.length !== 1) return null;
  const heading = toRow(only, false).heading;
  return heading === only.label ? null : heading;
}

/**
 * What a settled fold did, in one line: web's tool-group recap of its tool steps ("Read 3 files
 * · ran 2 commands"), or the one step's own heading, with its notes counted ("· 1 note"). The
 * agent's thinking is not work to recap. A failure keeps the fold on its duration ("Worked for
 * 12s"), so it is never hidden behind "Ran 9 commands".
 */
function settledFoldRecap(group: ReadonlyArray<WorkLogEntry>): ReadonlyArray<string> | null {
  if (group.some((entry) => entry.tone === "error")) return null;
  const tools = group.filter((entry) => entry.tone === "tool");
  const notes = group.filter((entry) => entry.tone === "info").length;
  const summary = summarizeToolCallGroup(tools);
  const lone = summary === null ? loneStepHeading(tools) : null;
  const work = summary !== null ? foldRecapParts(summary) : lone === null ? null : [lone];
  if (work === null) return null;
  return notes === 0 ? work : [...work, `${notes} ${notes === 1 ? "note" : "notes"}`];
}

function firstLine(value: string | undefined): string | null {
  if (!value) return null;
  const line = value.split("\n").find((candidate) => candidate.trim().length > 0);
  return line?.trim() || null;
}

/**
 * A shell command reads as web's "verb + target" sentence ("Ran git status", "Read
 * App.tsx"), from the shared command labels; the raw command stays on the row below.
 */
function commandHeading(entry: WorkLogEntry, live: boolean): string | null {
  const command = entry.command ?? entry.rawCommand;
  if (!command?.trim()) return null;
  const readable = deriveReadableCommandDisplay(command, live);
  return readable.target ? `${readable.verb} ${readable.target}` : readable.verb;
}

function toRow(entry: WorkLogEntry, foldRunning: boolean): ActivityRow {
  // In a working turn a step runs until its lifecycle settles, by the rule web shares
  // (`isLiveWorkStep`); a settled turn's unsettled step was cut off, so it reads as done.
  const live = foldRunning ? isLiveWorkStep(entry) : entry.completed === false;
  return {
    id: entry.id,
    // `toolTitle` is the tool's own name; `label` is the generic fallback
    // ("Tool call") that used to be the ONLY thing rendered.
    heading: commandHeading(entry, live) ?? (entry.toolTitle?.trim() || entry.label),
    detail: entry.detail?.trim() || null,
    command: firstLine(entry.command ?? entry.rawCommand),
    output: entry.output?.trim() || null,
    outputPreviewActivityId: entry.outputPreviewActivityId ?? null,
    outputPreviewBytes: entry.outputPreviewBytes ?? null,
    exitCode: entry.exitCode ?? null,
    changedFiles: entry.changedFiles ?? [],
    tone: entry.tone,
    completed: !live,
    ...(entry.itemType === "collab_agent_tool_call" ? { agentTask: true as const } : {}),
  };
}

function foldThought(entries: ReadonlyArray<WorkLogEntry>): ActivityFoldThought | null {
  const thought = deriveLiveThought(entries);
  return thought === null ? null : { text: thought.text, beforeRowId: thought.runningStepId };
}

function elapsedMs(startIso: string, endIso: string): number | null {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

/**
 * A turn's HTML renders and its reply, by the timeline rules every client
 * shares (`@ryco/client-runtime/state/session`): the pages read first and the
 * reply after them.
 */
function placeHtmlRenders(entries: ReadonlyArray<TimelineEntry>, runningTurnId: string | null) {
  const replyIds = deriveTerminalAssistantMessageIds(entries);
  const placed = placeRepliesAfterHtmlRenders(entries, replyIds, { runningTurnId });
  const rendersByTurn = collectTurnHtmlRenders(placed);
  return {
    entries: placed,
    /** The entry as a turn's reply with the pages the turn published above it. */
    replyUnderPages: (
      entry: TimelineEntry,
    ):
      | { readonly message: ChatMessage; readonly pages: ReadonlyArray<TurnHtmlRender> }
      | undefined => {
      if (entry.kind !== "message") return undefined;
      const { message } = entry;
      if (!message.turnId || !replyIds.has(message.id)) return undefined;
      const pages = rendersByTurn.get(message.turnId);
      return pages === undefined ? undefined : { message, pages };
    },
  };
}

/**
 * Groups CONSECUTIVE work entries. Consecutive matters: a turn whose activity
 * is interrupted by an assistant message produces two folds, which is what the
 * user saw happen.
 *
 * A fold is only emitted when it actually has rows. Work entries exist only for
 * the latest turn — `session-logic` drops activities whose `turnId` is not the
 * latest — so folds over scrollback would otherwise be empty shells.
 */
export function buildThreadTimelineRows(input: {
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly runningTurnId: string | null;
  readonly expandedFoldIds: ReadonlySet<string>;
  readonly now: string;
}): ReadonlyArray<ThreadTimelineRow> {
  const rows: ThreadTimelineRow[] = [];
  const placement = placeHtmlRenders(input.entries, input.runningTurnId);
  let pending: WorkLogEntry[] = [];
  const lastPageRowIndexByTurn = new Map<string, number>();
  const blankReplyByTurn = new Map<string, ChatMessage>();
  // The running turn's folds, by row index (pushed by `flush`).
  const runningFolds: Array<{ readonly index: number; readonly entries: WorkLogEntry[] }> = [];

  const flush = () => {
    if (pending.length === 0) return;
    const group = pending;
    pending = [];

    const turnId = group.find((entry) => entry.turnId)?.turnId ?? null;
    const running = turnId !== null && turnId === input.runningTurnId;
    // One turn may contain several non-consecutive activity groups separated by
    // assistant messages. `turnId` alone therefore collides in LegendList and
    // makes rows disappear; the first work-entry id keeps each fold unique and
    // stable as more activity is appended to that group.
    const foldId = `fold:${turnId ?? "unassigned"}:${group[0]?.id ?? rows.length}`;
    const startedAt = group[0]?.createdAt ?? null;
    const endedAt = group.at(-1)?.createdAt ?? null;

    // A running fold measures to NOW so the timer advances; a settled one
    // measures to its own last entry.
    const duration =
      startedAt === null
        ? null
        : elapsedMs(startedAt, running ? input.now : (endedAt ?? input.now));

    if (running) runningFolds.push({ index: rows.length, entries: group });
    // A failure keeps the duration label, so it is not hidden behind "Ran 9 commands".
    const recap = running ? null : settledFoldRecap(group);
    rows.push({
      kind: "activity-fold",
      id: foldId,
      turnId,
      status: running ? "running" : "settled",
      label: running
        ? "Working…"
        : recap !== null
          ? recap.join(PART_SEPARATOR)
          : duration === null
            ? "Worked"
            : `Worked for ${formatDuration(duration)}`,
      ...(recap !== null && recap.length > 1 ? { labelParts: recap } : {}),
      durationLabel: recap !== null && duration !== null ? formatDuration(duration) : null,
      rows: group.map((entry) => toRow(entry, running)),
      // Settled folds collapse to save space; the RUNNING one stays open,
      // because live progress is the main reason to have the phone open.
      // Once opened or closed by hand, the user's choice wins.
      expanded: input.expandedFoldIds.has(foldId)
        ? true
        : running && !input.expandedFoldIds.has(`collapsed:${foldId}`),
      liveThought: null,
    });
  };

  for (const entry of placement.entries) {
    if (entry.kind === "work") {
      pending.push(entry.entry);
      continue;
    }
    const reply = placement.replyUnderPages(entry);
    // The page answered: a blank reply under it would be an empty bubble, and
    // an unseen reply does not split the activity around it.
    if (reply !== undefined && isBlankSettledReply(reply.message)) {
      if (reply.message.turnId) blankReplyByTurn.set(reply.message.turnId, reply.message);
      continue;
    }
    flush();
    if (
      entry.kind === "message" &&
      entry.message.turnId &&
      isHtmlRenderOnlyMessage(entry.message)
    ) {
      lastPageRowIndexByTurn.set(entry.message.turnId, rows.length);
    }
    // A settled reply lists the pages at its foot. Until then it waits: a
    // streaming reply would carry the list down the screen as its text
    // arrives, and while the turn runs, its latest finished message only
    // stands in for the reply until the next one starts.
    rows.push(
      reply === undefined || reply.message.streaming || reply.message.turnId === input.runningTurnId
        ? { kind: "entry", id: entry.id, entry }
        : { kind: "entry", id: entry.id, entry, turnHtmlRenders: reply.pages },
    );
  }
  flush();

  // The agent's latest thought belongs to the work it is doing now: the running fold the feed ends on.
  const live = runningFolds.at(-1);
  const liveFold = live?.index === rows.length - 1 ? rows[live.index] : undefined;
  if (live !== undefined && liveFold?.kind === "activity-fold") {
    rows[live.index] = { ...liveFold, liveThought: foldThought(live.entries) };
  }

  // A turn that ended on a blank reply under its page: the page's row stands in for the reply.
  for (const [turnId, forkReply] of blankReplyByTurn) {
    const index = lastPageRowIndexByTurn.get(turnId);
    const row = index === undefined ? undefined : rows[index];
    if (index !== undefined && row?.kind === "entry") rows[index] = { ...row, forkReply };
  }

  return rows;
}

/**
 * Toggling has to record BOTH directions explicitly: "expanded" cannot be a
 * plain set, because a running fold defaults to open and collapsing it must
 * stick. `collapsed:<id>` is the negative marker.
 */
export function toggleFold(
  expandedFoldIds: ReadonlySet<string>,
  fold: ActivityFold,
): ReadonlySet<string> {
  const next = new Set(expandedFoldIds);
  if (fold.expanded) {
    next.delete(fold.id);
    next.add(`collapsed:${fold.id}`);
  } else {
    next.delete(`collapsed:${fold.id}`);
    next.add(fold.id);
  }
  return next;
}

/** Equal plain data (strings, numbers, arrays, plain objects), by value; identical objects at once. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => sameData(value, b[index]));
  }
  if (Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

/** `next`, or `previous` when it shows the same thing. Timeline entries compare by identity. */
function keepRow(previous: ThreadTimelineRow, next: ThreadTimelineRow): ThreadTimelineRow {
  if (previous.kind === "entry" || next.kind === "entry") {
    return previous.kind === "entry" &&
      next.kind === "entry" &&
      previous.entry === next.entry &&
      previous.forkReply === next.forkReply &&
      sameData(previous.turnHtmlRenders, next.turnHtmlRenders)
      ? previous
      : next;
  }
  const previousSteps = new Map(previous.rows.map((row) => [row.id, row]));
  let stepsKept = previous.rows.length === next.rows.length;
  const rows = next.rows.map((row, index) => {
    const kept = previousSteps.get(row.id);
    const step = kept !== undefined && sameData(kept, row) ? kept : row;
    if (step !== previous.rows[index]) stepsKept = false;
    return step;
  });
  if (
    stepsKept &&
    previous.id === next.id &&
    previous.turnId === next.turnId &&
    previous.status === next.status &&
    previous.label === next.label &&
    previous.durationLabel === next.durationLabel &&
    previous.expanded === next.expanded &&
    sameData(previous.liveThought, next.liveThought)
  ) {
    return previous;
  }
  return { ...next, rows };
}

/**
 * Keeps each row's object while it shows the same thing. `buildThreadTimelineRows` makes every
 * row anew, and the feed's list re-renders a mounted row whenever its item object changes (it
 * compares items by identity), so without this every row on screen re-rendered on each streamed
 * text delta; now only the streaming reply's row does. When no row changed, the previous array
 * itself comes back, so the list skips the update. One keeper per list.
 */
export function createThreadTimelineRowKeeper(): (
  rows: ReadonlyArray<ThreadTimelineRow>,
) => ReadonlyArray<ThreadTimelineRow> {
  let previousRows: ReadonlyArray<ThreadTimelineRow> = [];
  let previousById = new Map<string, ThreadTimelineRow>();
  return (rows) => {
    const byId = new Map<string, ThreadTimelineRow>();
    let unchanged = rows.length === previousRows.length;
    const kept = rows.map((row, index) => {
      const previous = previousById.get(row.id);
      const keptRow = previous === undefined ? row : keepRow(previous, row);
      byId.set(row.id, keptRow);
      if (keptRow !== previousRows[index]) unchanged = false;
      return keptRow;
    });
    previousById = byId;
    if (unchanged) return previousRows;
    previousRows = kept;
    return kept;
  };
}
