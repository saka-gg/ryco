/**
 * Claude's context compactions as `RuntimeContextCompaction` reports. Claude Code says "compacting",
 * runs the PostCompact hook with the summary (and waits for it), then writes the boundary with the
 * sizes. The hook answers at once and its summary travels on its own, so it may be read on either
 * side of the boundary.
 */
import type {
  ProviderRuntimeEvent,
  RuntimeContextCompaction,
  RuntimeThreadState,
  TurnId,
} from "@ryco/contracts";

import {
  compactionAmount,
  compactionDurationMs,
  compactionSummaryText,
} from "../contextCompactionReport.ts";

export type ClaudeCompactionPayload = Extract<
  ProviderRuntimeEvent,
  { readonly type: "thread.state.changed" }
>["payload"];

/** Where a report belongs: a later detail repeats the time and turn of the one it completes. */
export interface ClaudeCompactionAnchor {
  readonly createdAt: string;
  readonly turnId: TurnId | undefined;
}

export interface ClaudeCompactionReport extends ClaudeCompactionAnchor {
  readonly payload: ClaudeCompactionPayload;
}

export interface ClaudeCompactionTracker {
  readonly started: (id: string, at: ClaudeCompactionAnchor) => ClaudeCompactionReport | undefined;
  /** `id` names a compaction that never said it started. */
  readonly bounded: (
    id: string,
    at: ClaudeCompactionAnchor,
    message: unknown,
  ) => ClaudeCompactionReport;
  /** Undefined when no compaction is open. */
  readonly failed: (
    at: ClaudeCompactionAnchor,
    error?: string,
  ) => ClaudeCompactionReport | undefined;
  /** The PostCompact hook's summary; the report again when the boundary was already reported. */
  readonly summarized: (summary: unknown) => ClaudeCompactionReport | undefined;
}

export function makeClaudeCompactionTracker(): ClaudeCompactionTracker {
  let newest:
    | {
        readonly state: RuntimeThreadState;
        readonly known: RuntimeContextCompaction;
        readonly startedAt: string | undefined;
        readonly report: ClaudeCompactionReport;
      }
    | undefined;
  let pendingSummary: string | undefined;

  const report = (
    state: "compacting" | "compacted" | "compaction-failed",
    known: RuntimeContextCompaction,
    at: ClaudeCompactionAnchor,
    startedAt: string | undefined,
    detail?: unknown,
  ): ClaudeCompactionReport => {
    const next: ClaudeCompactionReport = {
      createdAt: at.createdAt,
      turnId: at.turnId,
      payload: { state, compaction: known, ...(detail !== undefined ? { detail } : {}) },
    };
    newest = { state, known, startedAt, report: next };
    return next;
  };

  return {
    started: (id, at) => {
      if (newest?.state === "compacting") return undefined;
      pendingSummary = undefined;
      return report("compacting", { id }, at, at.createdAt);
    },
    bounded: (id, at, message) => {
      // Stop can close the turn first; its compaction then ended as failed, and this corrects it.
      const open = newest !== undefined && newest.state !== "compacted" ? newest : undefined;
      const { trigger, pre_tokens, post_tokens, duration_ms, preserved_messages } =
        (message as { readonly compact_metadata?: Record<string, unknown> }).compact_metadata ?? {};
      const tokensBefore = compactionAmount(pre_tokens);
      const tokensAfter = compactionAmount(post_tokens);
      const durationMs =
        compactionAmount(duration_ms) ??
        (open?.startedAt !== undefined
          ? compactionDurationMs(open.startedAt, at.createdAt)
          : undefined);
      const kept = (preserved_messages as { readonly uuids?: unknown } | null | undefined)?.uuids;
      const summary = pendingSummary;
      pendingSummary = undefined;
      return report(
        "compacted",
        {
          id: open?.known.id ?? id,
          ...(trigger === "manual" || trigger === "auto" ? { trigger } : {}),
          ...(tokensBefore !== undefined ? { tokensBefore } : {}),
          ...(tokensAfter !== undefined ? { tokensAfter } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(Array.isArray(kept) ? { keptMessages: kept.length } : {}),
          ...(summary !== undefined ? { summary } : {}),
        },
        at,
        open?.startedAt,
        message,
      );
    },
    failed: (at, error) => {
      if (newest?.state !== "compacting") return undefined;
      pendingSummary = undefined;
      return report(
        "compaction-failed",
        newest.known,
        at,
        newest.startedAt,
        error !== undefined ? { error } : undefined,
      );
    },
    summarized: (value) => {
      const summary = compactionSummaryText(value);
      if (summary === undefined) return undefined;
      if (newest?.state !== "compacted" || newest.known.summary !== undefined) {
        pendingSummary = summary;
        return undefined;
      }
      return report(
        "compacted",
        { ...newest.known, summary },
        newest.report,
        newest.startedAt,
        newest.report.payload.detail,
      );
    },
  };
}
