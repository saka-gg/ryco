// FILE: workChapters.logic.ts
// Purpose: Presentation model for the transcript's "chapters" view of a turn:
//          every commentary paragraph the agent writes opens a chapter, and the
//          tool calls and reasoning that follow it are that chapter's steps.
//          Two or more finished calls read as one line ("Searched once, read 3
//          files"), what runs now is lifted into the turn's last line, and the
//          settled turn's results become the chips of its header.
// Layer: Web chat presentation helpers
// Exports: step classification/labels, a chapter's step layout, summaries,
//          result chips, and the shared work-entry label helpers the row
//          renderers use. The step status and reasoning readers are shared from
//          client-runtime (`liveWorkSteps`), which the phone's live activity
//          reads too.

import { formatDuration, type WorkLogEntry } from "../../session-logic";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import {
  basenameOfPath,
  deriveReadableCommandDisplay,
  isReasoningWorkEntry,
  isWorkNoticeEntry,
  reasoningEntryHeadline,
  reasoningEntryText,
  reasoningTail,
  resolveWorkEntryStatus,
  classifyToolCallSummaryCategory,
  type WorkEntryStatus,
} from "@ryco/client-runtime/state/session";
import { rycoToolWorkEntryPresentation } from "./workEntryActivity";

export type ChapterStepKind =
  | "think"
  | "read"
  | "search"
  | "edit"
  | "run"
  | "web"
  | "agent"
  | "image"
  | "tool"
  /** A call the user refused. */
  | "declined"
  /** A runtime notice (warning, info) — not a tool call, never "running". */
  | "note";

/** A step that is a call the agent made, not a thought or a notice. */
export type ChapterCallKind = Exclude<ChapterStepKind, "think" | "note" | "declined">;

export type ChapterStepMeta =
  | { readonly type: "diff"; readonly additions: number; readonly deletions: number }
  | { readonly type: "failed"; readonly exitCode: number | null }
  | { readonly type: "declined" };

export interface ChapterStepDisplay {
  readonly kind: ChapterStepKind;
  readonly status: WorkEntryStatus;
  /** Tense follows status: "Reading" while running, "Read" once settled. */
  readonly verb: string;
  readonly target: string | null;
  readonly meta: ChapterStepMeta | null;
}

// ---------------------------------------------------------------------------
// Shared work-entry label helpers (also used by the expandable tool rows).
// ---------------------------------------------------------------------------

/**
 * Pulls a file path out of a detail string that may be a JSON argument blob,
 * so a `Read {"file_path":"/a/b.ts"}` row can show just `b.ts`.
 */
export function extractFilePathFromDetail(detail: string): string | null {
  const plainPathMatch = /^(.+?\.[A-Za-z0-9][A-Za-z0-9._-]*)(?::\d+)?(?::\d+)?$/u.exec(
    detail.trim(),
  );
  if (plainPathMatch?.[1]?.includes("/")) {
    return plainPathMatch[1].trim();
  }
  const jsonMatch = /"(?:file_path|filePath|path|filename)"\s*:\s*"([^"]+)"/u.exec(detail);
  return jsonMatch?.[1]?.trim() ?? null;
}

export function workEntryRawCommand(
  workEntry: Pick<WorkLogEntry, "command" | "rawCommand">,
): string | null {
  return workEntry.rawCommand?.trim() || workEntry.command?.trim() || null;
}

/**
 * Provider read tools (e.g. Claude's `Read`) arrive as generic dynamic tool
 * calls without a `file-read` requestKind, so the tool name decides.
 */
/**
 * The provider tool's own name. Claude's tools arrive as generic dynamic tool
 * calls whose detail reads `Read: {"file_path": …}`, so fall back to that
 * prefix when the title is the generic one.
 */
function providerToolName(workEntry: Pick<WorkLogEntry, "toolTitle" | "detail">): string {
  const title = (workEntry.toolTitle ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (title.length > 0 && title !== "toolcall" && title !== "tool") {
    return title;
  }
  const prefix = /^([A-Za-z][\w-]*):\s*[{[]/u.exec(workEntry.detail?.trim() ?? "")?.[1];
  return (prefix ?? "").toLowerCase().replace(/[^a-z]/g, "");
}

export function isFileReadToolEntry(
  workEntry: Pick<WorkLogEntry, "toolTitle" | "detail">,
): boolean {
  const name = providerToolName(workEntry);
  return name === "read" || name === "readfile" || name === "viewfile";
}

function isSearchToolEntry(workEntry: Pick<WorkLogEntry, "toolTitle" | "detail">): boolean {
  const name = providerToolName(workEntry);
  return name === "grep" || name === "glob" || name === "search" || name === "find";
}

function isWebFetchToolEntry(workEntry: Pick<WorkLogEntry, "toolTitle" | "detail">): boolean {
  const name = providerToolName(workEntry);
  return name === "webfetch" || name === "fetch" || name === "websearch";
}

/**
 * The short trailing phrase after a row's verb: the humanized command target,
 * a filename, or a clean detail line. Null when the heading already says it.
 */
export function workEntryPreview(
  workEntry: Pick<
    WorkLogEntry,
    "detail" | "command" | "rawCommand" | "changedFiles" | "requestKind" | "itemType"
  >,
  workspaceRoot: string | undefined,
): string | null {
  const command = workEntry.command ?? workEntry.rawCommand;
  if (command) {
    return deriveReadableCommandDisplay(command).target;
  }

  if ((workEntry.changedFiles?.length ?? 0) > 0) {
    const changedFiles = workEntry.changedFiles!;
    const [firstPath] = changedFiles;
    if (firstPath) {
      return changedFiles.length === 1
        ? basenameOfPath(formatWorkspaceRelativePath(firstPath, workspaceRoot))
        : `${changedFiles.length} files`;
    }
  }

  const detail = workEntry.detail?.trim();
  if (!detail) {
    return null;
  }

  const filePath = extractFilePathFromDetail(detail);
  if (filePath) {
    return basenameOfPath(filePath);
  }

  const isFileRelated =
    workEntry.requestKind === "file-read" ||
    workEntry.requestKind === "file-change" ||
    workEntry.itemType === "file_change";
  // For file rows the heading alone is enough — never surface raw arguments.
  if (isFileRelated) {
    return null;
  }
  if (detail.startsWith("{") || detail.startsWith("[")) {
    return null;
  }
  return detail;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

export function entryElapsedMs(
  entry: Pick<WorkLogEntry, "startedAt" | "lastActivityAt" | "createdAt">,
): number | null {
  const start = Date.parse(entry.startedAt ?? entry.createdAt);
  const end = Date.parse(entry.lastActivityAt ?? entry.createdAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return null;
  }
  return end - start;
}

/** The provider's own image tool makes an image, as opposed to a call that looks at one. */
export function isImageGenerationEntry(
  entry: Pick<WorkLogEntry, "itemType" | "toolTitle" | "label">,
): boolean {
  return (
    entry.itemType === "image_view" &&
    /^image generation/iu.test((entry.toolTitle ?? entry.label).trim())
  );
}

/** An image that is being made or was: one that failed reads as a step like any other. */
export function startsImage(entry: WorkLogEntry): boolean {
  return isImageGenerationEntry(entry) && resolveWorkEntryStatus(entry) !== "failed";
}

/** A call that still runs, or the thought being written. */
export function isRunningStep(entry: WorkLogEntry): boolean {
  if (isReasoningWorkEntry(entry)) return !entry.completed;
  return !isWorkNoticeEntry(entry) && resolveWorkEntryStatus(entry) === "running";
}

export function classifyChapterStep(entry: WorkLogEntry): ChapterStepKind {
  if (entry.approval?.decision === "decline") return "declined";
  if (isReasoningWorkEntry(entry)) return "think";
  if (isWorkNoticeEntry(entry)) return "note";
  if (isImageGenerationEntry(entry)) return "image";
  if (entry.itemType === "web_search" || isWebFetchToolEntry(entry)) return "web";
  if (isFileReadToolEntry(entry)) return "read";
  if (isSearchToolEntry(entry)) return "search";
  if (entry.taskId) return "agent";
  switch (classifyToolCallSummaryCategory(entry)) {
    case "command":
      return "run";
    case "edit":
      return "edit";
    case "read":
      return "read";
    case "search":
      return "search";
    case "agent":
      return "agent";
    case "device":
    case "computer":
    case "tool":
    case "other":
      return "tool";
  }
}

/** Last two path segments ("relay/client.ts"); the row's tooltip has the rest. */
function compactPath(path: string): string {
  const segments = path.replaceAll("\\", "/").split("/").filter(Boolean);
  return segments.slice(-2).join("/") || path;
}

function capitalize(value: string): string {
  const trimmed = value.trim();
  return trimmed.length === 0 ? value : `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function sumChangedFileStats(entry: WorkLogEntry): { additions: number; deletions: number } | null {
  const stats = entry.changedFileStats;
  if (
    !stats?.some((file) => typeof file.additions === "number" || typeof file.deletions === "number")
  ) {
    return null;
  }
  return stats.reduce(
    (total, file) => ({
      additions: total.additions + (file.additions ?? 0),
      deletions: total.deletions + (file.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  );
}

function stepMeta(
  entry: WorkLogEntry,
  kind: ChapterStepKind,
  status: WorkEntryStatus,
): ChapterStepMeta | null {
  if (status === "failed") return { type: "failed", exitCode: entry.exitCode || null };
  if (status === "running" || kind !== "edit") return null;
  const diff = sumChangedFileStats(entry);
  return diff ? { type: "diff", ...diff } : null;
}

/** Verb, target and trailing meta for one step row. */
export function deriveChapterStepDisplay(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
): ChapterStepDisplay {
  const kind = classifyChapterStep(entry);
  if (kind === "note") {
    // Notices happen in an instant: no spinner, no tense change.
    const detail = entry.detail?.trim();
    return {
      kind,
      status: entry.tone === "error" ? "failed" : "completed",
      verb: entry.label,
      target: detail && !detail.startsWith("{") ? detail : null,
      meta: null,
    };
  }
  if (kind === "declined") {
    return {
      kind,
      status: "completed",
      verb: entry.detail ?? entry.label,
      target: null,
      meta: { type: "declined" },
    };
  }
  const status = resolveWorkEntryStatus(entry);
  const running = status === "running";
  const meta = stepMeta(entry, kind, status);

  if (kind === "think") {
    const elapsed = entryElapsedMs(entry);
    const headline = reasoningEntryHeadline(entry);
    return {
      kind,
      status,
      verb: running
        ? "Thinking"
        : elapsed !== null && elapsed >= 1000
          ? `Thought for ${formatDuration(elapsed)}`
          : "Thought",
      // A headline names the thought; otherwise the live row shows the newest words.
      target: headline ?? (running ? reasoningTail(reasoningEntryText(entry)) || null : null),
      meta,
    };
  }

  // The normalized command reads cleanly; the raw one may still carry a
  // `/bin/zsh -lc "…"` wrapper.
  const command = entry.command?.trim() || workEntryRawCommand(entry);
  if (command && (kind === "run" || kind === "read" || kind === "search")) {
    const readable = deriveReadableCommandDisplay(command, running);
    return { kind, status, verb: readable.verb, target: readable.target, meta };
  }

  if (kind === "edit") {
    const files = entry.changedFiles ?? [];
    const [first] = files;
    const target =
      files.length > 1
        ? `${files.length} files`
        : first
          ? compactPath(formatWorkspaceRelativePath(first, workspaceRoot))
          : workEntryPreview(entry, workspaceRoot);
    return {
      kind,
      status,
      verb: running ? "Editing" : "Edited",
      target,
      meta,
    };
  }

  const preview = workEntryPreview(entry, workspaceRoot);
  switch (kind) {
    case "read":
      return {
        kind,
        status,
        verb: running ? "Reading" : "Read",
        target: preview,
        meta,
      };
    case "search":
      return {
        kind,
        status,
        verb: running ? "Searching" : "Searched",
        target: preview,
        meta,
      };
    case "web":
      return {
        kind,
        status,
        verb:
          entry.itemType === "web_search" || /search/i.test(entry.toolTitle ?? "")
            ? running
              ? "Searching the web"
              : "Searched the web"
            : running
              ? "Fetching"
              : "Fetched",
        target: preview,
        meta,
      };
    case "agent":
      return {
        kind,
        status,
        verb: running ? "Delegating" : "Delegated",
        target: entry.agentRole ?? preview ?? entry.label,
        meta,
      };
    case "image":
      return {
        kind,
        status,
        verb: running ? "Making an image" : "Made an image",
        target: null,
        meta,
      };
    case "run":
      return {
        kind,
        status,
        verb: running ? "Running" : "Ran",
        target: preview,
        meta,
      };
    default: {
      const device = rycoToolWorkEntryPresentation(entry);
      if (device) {
        return {
          kind,
          status,
          verb: device.verb,
          target: device.target,
          meta,
        };
      }
      const heading = capitalize(
        (entry.toolTitle ?? entry.label).replace(/\s+(?:complete|completed)\s*$/i, ""),
      );
      return {
        kind,
        status,
        verb: heading,
        target: preview && preview.toLowerCase() !== heading.toLowerCase() ? preview : null,
        meta,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Chapters
// ---------------------------------------------------------------------------

/** Finished steps read as one line: "Edited 2 files, ran 1 command", with what failed after it. */
export interface ChapterStepSummary {
  readonly text: string;
  readonly failed: number;
  /** The one kind of call in it, or null for a mix. */
  readonly kind: ChapterStepKind | null;
}

/** One line of a chapter: a step of its own, or finished steps folded behind their summary. */
export type ChapterStepItem =
  | { readonly type: "step"; readonly entry: WorkLogEntry }
  | {
      readonly type: "group";
      readonly id: string;
      readonly summary: ChapterStepSummary;
      readonly entries: ReadonlyArray<WorkLogEntry>;
    };

export interface ChapterStepLayout {
  readonly items: ReadonlyArray<ChapterStepItem>;
  /** The live chapter's calls that still run, or the one that just failed: the turn's last lines. */
  readonly live: ReadonlyArray<WorkLogEntry>;
  /** Nothing runs and the newest thing in the live chapter is not its own text: it thinks. */
  readonly thinking: boolean;
  /** The thought that is being written, for the thinking line to open. */
  readonly thought: WorkLogEntry | null;
}

/**
 * Lays out a chapter's steps. Two or more finished calls fold into one summary line that lists
 * them with the thinking between them; a single one stands on its own. Thinking alone leaves no
 * line while the turn works, and one line once it settled. Notices always show.
 */
export function layoutChapterSteps(
  entries: ReadonlyArray<WorkLogEntry>,
  options: {
    readonly live: boolean;
    readonly turnSettled: boolean;
    readonly textAt: string | null;
  },
): ChapterStepLayout {
  const newest = entries.at(-1);
  const calls: WorkLogEntry[] = [];
  const thoughts: WorkLogEntry[] = [];
  const notes: WorkLogEntry[] = [];
  const running: WorkLogEntry[] = [];
  for (const entry of entries) {
    const kind = classifyChapterStep(entry);
    if (kind === "think") thoughts.push(entry);
    else if (kind === "note" || kind === "declined") notes.push(entry);
    else if (options.live && resolveWorkEntryStatus(entry) === "running") running.push(entry);
    else calls.push(entry);
  }
  const justFailed =
    options.live && running.length === 0 && newest !== undefined && newest === calls.at(-1)
      ? resolveWorkEntryStatus(newest) === "failed"
      : false;
  if (justFailed) calls.pop();

  const items: ChapterStepItem[] = [];
  const folded = new Set([...calls, ...thoughts]);
  if (calls.length > 1) {
    items.push({
      type: "group",
      id: calls[0]!.id,
      summary: summarizeCalls(calls),
      entries: entries.filter((entry) => folded.has(entry)),
    });
  } else {
    if (options.turnSettled && thoughts.length > 1) {
      items.push({
        type: "group",
        id: thoughts[0]!.id,
        summary: { text: describeThinking(thoughts), failed: 0, kind: "think" },
        entries: thoughts,
      });
    } else if (options.turnSettled && thoughts[0]) {
      items.push({ type: "step", entry: thoughts[0] });
    }
    if (calls[0]) items.push({ type: "step", entry: calls[0] });
  }
  for (const entry of notes) items.push({ type: "step", entry });

  const live = justFailed && newest ? [newest] : running;
  const thought = newest && isReasoningWorkEntry(newest) && !newest.completed ? newest : null;
  // The paragraph leads its chapter; only the thinking before it can be older.
  const textIsNewest =
    options.textAt !== null &&
    thought === null &&
    (newest === undefined || (newest.startedAt ?? newest.createdAt) <= options.textAt);
  return {
    items,
    live,
    thinking: options.live && live.length === 0 && !textIsNewest,
    thought,
  };
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
const times = (count: number) => (count === 1 ? "once" : `${count} times`);

/** What the entries of one kind came to, as a clause of the summary line. */
function describeCalls(kind: ChapterCallKind, entries: ReadonlyArray<WorkLogEntry>): string {
  const count = entries.length;
  switch (kind) {
    case "read":
      return `read ${plural(countReadFiles(entries), "file")}`;
    case "search":
      return `searched ${times(count)}`;
    case "edit":
      return `edited ${plural(countEditedFiles(entries), "file")}`;
    case "run":
      return `ran ${plural(count, "command")}`;
    case "web":
      return `looked on the web ${times(count)}`;
    case "agent":
      return `started ${plural(count, "agent")}`;
    case "image":
      return `made ${plural(count, "image")}`;
    case "tool":
      return `made ${plural(count, "tool call")}`;
  }
}

/** Calls by kind, in the order each kind first came up. */
function callsByKind(
  entries: ReadonlyArray<WorkLogEntry>,
): ReadonlyMap<ChapterCallKind, WorkLogEntry[]> {
  const byKind = new Map<ChapterCallKind, WorkLogEntry[]>();
  for (const entry of entries) {
    const kind = classifyChapterStep(entry);
    if (kind === "think" || kind === "note" || kind === "declined") continue;
    const group = byKind.get(kind);
    if (group) group.push(entry);
    else byKind.set(kind, [entry]);
  }
  return byKind;
}

export function summarizeCalls(entries: ReadonlyArray<WorkLogEntry>): ChapterStepSummary {
  const byKind = callsByKind(entries);
  const kinds = [...byKind.keys()];
  return {
    text: capitalize(kinds.map((kind) => describeCalls(kind, byKind.get(kind)!)).join(", ")),
    failed: entries.filter((entry) => resolveWorkEntryStatus(entry) === "failed").length,
    kind: kinds.length === 1 ? kinds[0]! : null,
  };
}

function describeThinking(thoughts: ReadonlyArray<WorkLogEntry>): string {
  const total = thoughts.reduce((sum, entry) => sum + (entryElapsedMs(entry) ?? 0), 0);
  return total >= 1000 ? `Thought for ${formatDuration(total)}` : "Thought";
}

/** Files the reads name; a read that names none counts as one of its own. */
function countReadFiles(entries: ReadonlyArray<WorkLogEntry>): number {
  return new Set(
    entries.map(
      (entry) =>
        extractFilePathFromDetail(entry.detail ?? "") ?? workEntryRawCommand(entry) ?? entry.id,
    ),
  ).size;
}

function countEditedFiles(entries: ReadonlyArray<WorkLogEntry>): number {
  const files = new Set<string>();
  for (const entry of entries) {
    const paths = entry.changedFiles ?? [];
    if (paths.length === 0) files.add(entry.id);
    for (const path of paths) files.add(path);
  }
  return files.size;
}

// ---------------------------------------------------------------------------
// Results of a settled turn
// ---------------------------------------------------------------------------

/** A chip of a settled turn's header. */
export type TurnResultChip =
  | { readonly kind: ChapterCallKind | "page"; readonly text: string }
  | { readonly kind: "diff"; readonly additions: number; readonly deletions: number }
  | { readonly kind: "failed"; readonly text: string };

const CHIP_ORDER = [
  "agent",
  "search",
  "read",
  "image",
  "page",
  "edit",
  "run",
  "web",
  "tool",
] as const;

const NO_RESULTS = { agents: 0, images: 0, pages: 0 };

/**
 * What a settled turn came to, from its own work: counts by kind, the lines it changed, the tests
 * its last test run passed. Failures only count when nothing of their kind succeeded afterwards.
 */
export function deriveTurnResultChips(
  entries: ReadonlyArray<WorkLogEntry>,
  changedLines: { readonly additions: number; readonly deletions: number } | null,
  results: {
    readonly agents: number;
    readonly images: number;
    readonly pages: number;
  } = NO_RESULTS,
): ReadonlyArray<TurnResultChip> {
  const byKind = callsByKind(entries);
  const chips: TurnResultChip[] = [];
  let failed = 0;
  for (const kind of CHIP_ORDER) {
    if (kind === "page") {
      if (results.pages > 0) chips.push({ kind, text: plural(results.pages, "page") });
      continue;
    }
    // A command can change files too, without a call of its own for it.
    const calls = byKind.get(kind) ?? [];
    // What the turn has to show counts, not the calls that led there.
    const shown = kind === "agent" ? results.agents : kind === "image" ? results.images : 0;
    if (shown > 0) {
      chips.push({ kind, text: plural(shown, kind) });
      continue;
    }
    if (calls.length === 0 && (kind !== "edit" || changedLines === null)) continue;
    const lastSuccess = calls.findLastIndex((entry) => resolveWorkEntryStatus(entry) !== "failed");
    failed += calls.length - 1 - lastSuccess;
    if (kind === "edit") {
      const lines = changedLines ?? sumEditedLines(calls);
      if (lines.additions + lines.deletions > 0) chips.push({ kind: "diff", ...lines });
      else if (calls.length > 0) {
        chips.push({ kind, text: plural(countEditedFiles(calls), "edited file") });
      }
      continue;
    }
    chips.push({ kind, text: chipText(kind, calls) });
  }
  if (failed > 0) chips.push({ kind: "failed", text: `${failed} failed` });
  return chips;
}

function chipText(
  kind: Exclude<ChapterCallKind, "edit">,
  calls: ReadonlyArray<WorkLogEntry>,
): string {
  const count = calls.length;
  switch (kind) {
    case "search":
      return plural(count, "search", "searches");
    case "read":
      return `${plural(countReadFiles(calls), "file")} read`;
    case "run": {
      const passed = passedTestCount(calls);
      return passed === null ? plural(count, "command") : `${passed} passed`;
    }
    case "web":
      return plural(count, "web lookup");
    case "agent":
      return plural(count, "agent");
    case "image":
      return plural(count, "image");
    case "tool":
      return plural(count, "tool call");
  }
}

function sumEditedLines(entries: ReadonlyArray<WorkLogEntry>) {
  let additions = 0;
  let deletions = 0;
  for (const entry of entries) {
    const diff = sumChangedFileStats(entry);
    additions += diff?.additions ?? 0;
    deletions += diff?.deletions ?? 0;
  }
  return { additions, deletions };
}

/**
 * Test totals as runners print them: `Tests  20 passed (20)` (Vitest), `Tests: 20 passed, 20
 * total` (Jest), `20 passed in 1.2s` (pytest), `test result: ok. 20 passed` (cargo).
 */
const PASSED_TESTS_PATTERN =
  /(?:\bTests:?\s[^\n]*?|\btest result: ok\. )(\d+) passed|(\d+) passed(?:, [^\n]*)? in [\d.]+ ?m?s/gu;
/** Totals close a run's output; a long output is only read near its end. */
const TEST_OUTPUT_TAIL_CHARS = 4000;

/** The tests the last test run passed; null without one, or when it failed or was cut short. */
function passedTestCount(entries: ReadonlyArray<WorkLogEntry>): number | null {
  for (const entry of entries.toReversed()) {
    if (!entry.output || entry.outputPreviewActivityId !== undefined) continue;
    // oxlint-disable-next-line no-control-regex -- the colors of a terminal
    const tail = entry.output.slice(-TEST_OUTPUT_TAIL_CHARS).replace(/\u001b\[[\d;]*m/gu, "");
    const total = [...tail.matchAll(PASSED_TESTS_PATTERN)].at(-1);
    if (!total) continue;
    return resolveWorkEntryStatus(entry) === "failed" ? null : Number(total[1] ?? total[2]);
  }
  return null;
}
