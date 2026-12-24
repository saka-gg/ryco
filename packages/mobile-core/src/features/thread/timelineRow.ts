import { forkOriginAccessibleLabel, type TimelineEntry } from "@ryco/client-runtime/state/session";

import type { threadContract } from "./contract.ts";

export type TimelineRow =
  (typeof threadContract)["topics"]["timeline"]["lists"]["rows"]["item"]["Type"];

const REST = { detail: null, streaming: false, truncated: false, failed: false } as const;

function toRow(entry: TimelineEntry): TimelineRow {
  const base = { ...REST, id: entry.id, createdAt: entry.createdAt };
  switch (entry.kind) {
    case "message":
      return {
        ...base,
        kind: entry.message.role,
        text: entry.message.text,
        streaming: entry.message.streaming,
        truncated: entry.message.textPreview !== undefined,
      };
    case "work":
      return {
        ...base,
        kind: "work",
        text: entry.entry.toolTitle ?? entry.entry.label,
        detail: entry.entry.command ?? entry.entry.detail ?? null,
        failed: entry.entry.tone === "error",
      };
    case "proposed-plan":
      return { ...base, kind: "plan", text: entry.proposedPlan.planMarkdown };
    case "user-input-exchange":
      return {
        ...base,
        kind: "question",
        text: entry.exchange.questions.map(({ question }) => question).join("\n"),
        detail:
          entry.exchange.questions
            .flatMap(({ answer }) => (answer === null ? [] : [answer]))
            .join("\n") || null,
      };
    case "context-compaction":
      return { ...base, kind: "notice", text: entry.marker.label };
    case "context-handoff":
      return { ...base, kind: "notice", text: "The conversation moved to another model." };
    case "model-switch":
      return {
        ...base,
        kind: "notice",
        text: `Model changed from ${entry.marker.from.model} to ${entry.marker.to.model}.`,
      };
    case "fork-origin":
      return { ...base, kind: "notice", text: forkOriginAccessibleLabel(entry.marker) };
  }
}

// The timeline index keeps an unchanged entry's object, so its row stays the
// same object too and the bridge skips it without comparing text.
const rowByEntry = new WeakMap<TimelineEntry, TimelineRow>();

export function timelineRowOf(entry: TimelineEntry): TimelineRow {
  const known = rowByEntry.get(entry);
  if (known !== undefined) return known;
  const row = toRow(entry);
  rowByEntry.set(entry, row);
  return row;
}
