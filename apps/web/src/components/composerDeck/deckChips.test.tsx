import type { FollowUpQueueRow } from "@ryco/client-runtime/state/message-queue";
import { describe, expect, it } from "vite-plus/test";

import { queueChip } from "./deckChips";

const row = (id: string, status: FollowUpQueueRow["status"] = "queued"): FollowUpQueueRow => ({
  id,
  source: "local",
  status,
  summary: `Message ${id}`,
  failureDetail: null,
  author: "user",
});

type Queue = Parameters<typeof queueChip>[0];

const chip = (rows: Queue["rows"], queue: Omit<Queue, "rows"> = {}) => {
  const { label, detail, tone } = queueChip({ rows, ...queue });
  return { label, detail, tone };
};

describe("the queue on the deck's line", () => {
  it("names the next message while all is well", () => {
    expect(chip([row("a"), row("b")])).toEqual({
      label: "2 queued",
      detail: "Message a",
      tone: undefined,
    });
  });

  it("says which message is being edited, before anything else", () => {
    expect(chip([row("a", "failed"), row("b")], { editingId: "b" })).toEqual({
      label: "Editing",
      detail: "Message b",
      tone: "warn",
    });
  });

  it("says what was not sent, also when only its file did not get through", () => {
    const heldSends = new Map([["b", { uploads: { failed: true } }]]);
    expect(chip([row("a"), row("b")], { heldSends })).toEqual({
      label: "1 not sent",
      detail: "Message b",
      tone: "warn",
    });
    expect(chip([row("a", "failed"), row("b")], { heldSends }).label).toBe("2 not sent");
  });
});
