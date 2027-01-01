/**
 * Codex context compaction, as one `RuntimeContextCompaction` per compaction. Codex names it by
 * its `contextCompaction` item (started, then completed); `thread/compacted` is the older signal
 * for the same thing and may arrive next to it. Neither carries a size: Codex counts the context
 * again after compacting and reports it as ordinary token usage, before or after the item
 * completes.
 *
 * @module codexCompaction
 */
import {
  EventId,
  type ProviderRuntimeEvent,
  type RuntimeContextCompaction,
  type TurnId,
} from "@ryco/contracts";

import { compactionDurationMs } from "../contextCompactionReport.ts";

type CompactionEvent = Extract<ProviderRuntimeEvent, { readonly type: "thread.state.changed" }>;

interface TrackedCompaction {
  /** The last event reported for it; a later detail repeats this one's time, turn and state. */
  event: CompactionEvent;
  known: RuntimeContextCompaction;
  readonly startedAt: string | undefined;
}

export interface CodexCompactionTracker {
  /** Completes the compaction events in `mapped` and adds the ones Codex left out. */
  readonly annotate: (
    mapped: ReadonlyArray<ProviderRuntimeEvent>,
  ) => ReadonlyArray<ProviderRuntimeEvent>;
}

/**
 * Per-session state: the context's last known size and the newest compaction.
 * `isRequested` says whether Ryco asked for the compaction this turn runs.
 */
export function makeCodexCompactionTracker(
  isRequested: (turnId: TurnId) => boolean,
): CodexCompactionTracker {
  let lastUsedTokens: number | undefined;
  /** This Codex reports compactions as items: `thread/compacted` only repeats them. */
  let reportsItems = false;
  let current: TrackedCompaction | undefined;

  const report = (
    base: CompactionEvent,
    state: "compacting" | "compacted" | "compaction-failed",
    known: RuntimeContextCompaction,
    startedAt: string | undefined,
  ): CompactionEvent => {
    const event: CompactionEvent = {
      ...base,
      payload: { ...base.payload, state, compaction: known },
    };
    current = { event, known, startedAt };
    return event;
  };

  const started = (event: CompactionEvent, id: string): CompactionEvent =>
    report(
      event,
      "compacting",
      {
        id,
        // `/compact` may still wait for its turn's id here, so only a sure trigger is named.
        ...(event.turnId !== undefined && isRequested(event.turnId)
          ? { trigger: "manual" as const }
          : {}),
        ...(lastUsedTokens !== undefined ? { tokensBefore: lastUsedTokens } : {}),
      },
      event.createdAt,
    );

  const compacted = (event: CompactionEvent, id: string): CompactionEvent => {
    const open = current?.known.id === id ? current : undefined;
    const startedAt = open?.startedAt;
    const durationMs =
      startedAt !== undefined ? compactionDurationMs(startedAt, event.createdAt) : undefined;
    const tokensBefore = open?.known.tokensBefore ?? lastUsedTokens;
    return report(
      event,
      "compacted",
      {
        id,
        trigger: event.turnId !== undefined && isRequested(event.turnId) ? "manual" : "auto",
        ...(tokensBefore !== undefined ? { tokensBefore } : {}),
        ...(open?.known.tokensAfter !== undefined ? { tokensAfter: open.known.tokensAfter } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      },
      startedAt,
    );
  };

  /** The open compaction ended with its turn or its process, without a result. */
  const failOpen = (cause: ProviderRuntimeEvent): ReadonlyArray<CompactionEvent> => {
    if (current?.event.payload.state !== "compacting") return [];
    const { event, known, startedAt } = current;
    return [
      report(
        {
          ...event,
          eventId: EventId.make(`${cause.eventId}:compaction`),
          createdAt: cause.createdAt,
        },
        "compaction-failed",
        known,
        startedAt,
      ),
    ];
  };

  /** Takes the context's new size; returns the compaction again when it was reported without it. */
  const observeUsage = (
    event: Extract<ProviderRuntimeEvent, { readonly type: "thread.token-usage.updated" }>,
  ): ReadonlyArray<CompactionEvent> => {
    const { usedTokens } = event.payload.usage;
    lastUsedTokens = usedTokens;
    if (current === undefined || event.turnId !== current.event.turnId) return [];
    const { event: reported, known, startedAt } = current;
    // The request that wrote the summary reports usage too, as large as the context it read.
    const shrunk = known.tokensBefore !== undefined && usedTokens < known.tokensBefore;
    if (reported.payload.state === "compacting") {
      if (shrunk) current = { ...current, known: { ...known, tokensAfter: usedTokens } };
      return [];
    }
    if (reported.payload.state !== "compacted" || known.tokensAfter !== undefined || !shrunk) {
      return [];
    }
    return [
      report(
        { ...reported, eventId: EventId.make(`${event.eventId}:compaction`) },
        "compacted",
        { ...known, tokensAfter: usedTokens },
        startedAt,
      ),
    ];
  };

  const annotateEvent = (event: ProviderRuntimeEvent): ReadonlyArray<ProviderRuntimeEvent> => {
    switch (event.type) {
      case "thread.token-usage.updated":
        return [event, ...observeUsage(event)];
      case "turn.completed":
      case "turn.aborted":
      case "session.exited":
        return [...failOpen(event), event];
      case "thread.state.changed": {
        const id = event.payload.compaction?.id;
        if (event.payload.state === "compacting" && id !== undefined) {
          reportsItems = true;
          return [...failOpen(event), started(event, id)];
        }
        if (event.payload.state !== "compacted") return [event];
        if (id !== undefined) {
          reportsItems = true;
          return [compacted(event, id)];
        }
        return reportsItems ? [] : [compacted(event, event.eventId)];
      }
      default:
        return [event];
    }
  };

  return { annotate: (mapped) => mapped.flatMap(annotateEvent) };
}
