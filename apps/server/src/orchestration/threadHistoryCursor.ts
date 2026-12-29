import {
  OrchestrationThreadHistoryCursor,
  type OrchestrationThreadHistoryCollection,
  type ThreadId,
} from "@ryco/contracts";
import { isRecord } from "@ryco/shared/unknownValue";

export type CreatedAtCursorOrder = {
  readonly createdAt: string;
  readonly id: string;
};

export type ActivityCursorPosition = CreatedAtCursorOrder & {
  readonly sequence: number | null;
};

/**
 * Activities page through two lists at once: an agent's work, whose rows carry no sequence, and
 * the sequenced rows (requests and their answers). The cursor's own fields name the oldest row
 * held of one list; `other` says how far the other list was read: its oldest row held, or `null`
 * for none of it yet. Without `other` (older cursors, and lists of one kind) the sequenced rows
 * are read in full before the work.
 */
export type ActivityCursorOrder = ActivityCursorPosition & {
  readonly other?: ActivityCursorPosition | null | undefined;
};

/** Where each list continues: before a row, from its newest (`null`), or not at all. */
export interface ActivityHistoryPositions {
  readonly work: ActivityCursorPosition | null;
  readonly sequenced: ActivityCursorPosition | null | "exhausted";
}

export const ACTIVITY_HISTORY_START: ActivityHistoryPositions = { work: null, sequenced: null };

export function activityHistoryPositions(order: ActivityCursorOrder): ActivityHistoryPositions {
  const { other, ...position } = order;
  return position.sequence === null
    ? { work: position, sequenced: other === undefined ? "exhausted" : other }
    : { work: other ?? null, sequenced: position };
}

/** The cursor for `positions`, or null while no row of either list was read. */
export function activityCursorOrder(
  positions: ActivityHistoryPositions,
): ActivityCursorOrder | null {
  const { work, sequenced } = positions;
  if (work !== null) return sequenced === "exhausted" ? work : { ...work, other: sequenced };
  return sequenced === "exhausted" ? null : sequenced;
}

/** The positions after reading `rows`, which continue the lists from `positions`, oldest last. */
export function advanceActivityHistoryPositions(
  positions: ActivityHistoryPositions,
  rows: ReadonlyArray<ActivityCursorPosition>,
): ActivityHistoryPositions {
  let { work, sequenced } = positions;
  for (const { sequence, createdAt, id } of rows) {
    if (sequence === null) work = { sequence, createdAt, id };
    else sequenced = { sequence, createdAt, id };
  }
  return { work, sequenced };
}

export type CheckpointCursorOrder = {
  readonly checkpointTurnCount: number;
  readonly id: string;
};

export type ThreadHistoryCursorOrder =
  | CreatedAtCursorOrder
  | ActivityCursorOrder
  | CheckpointCursorOrder;

interface ThreadHistoryCursorPayload {
  readonly version: 1;
  readonly threadId: string;
  readonly collection: OrchestrationThreadHistoryCollection;
  readonly order: ThreadHistoryCursorOrder;
}

export type ThreadHistoryCursorDecodeResult =
  | { readonly ok: true; readonly order: ThreadHistoryCursorOrder }
  | {
      readonly ok: false;
      readonly reason: "invalid-cursor" | "unsupported-version";
    };

function isOrderForCollection(
  collection: OrchestrationThreadHistoryCollection,
  value: unknown,
): value is ThreadHistoryCursorOrder {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.length === 0) {
    return false;
  }
  if (collection === "checkpoints") {
    return (
      typeof value.checkpointTurnCount === "number" &&
      Number.isSafeInteger(value.checkpointTurnCount) &&
      value.checkpointTurnCount >= 0
    );
  }
  if (
    typeof value.createdAt !== "string" ||
    value.createdAt.length === 0 ||
    !Number.isFinite(Date.parse(value.createdAt))
  ) {
    return false;
  }
  if (collection === "activities") {
    if (
      value.sequence !== null &&
      !(
        typeof value.sequence === "number" &&
        Number.isSafeInteger(value.sequence) &&
        value.sequence >= 0
      )
    ) {
      return false;
    }
    const { other } = value;
    if (other === undefined || other === null) return true;
    return (
      isRecord(other) &&
      other.other === undefined &&
      (other.sequence === null) !== (value.sequence === null) &&
      isOrderForCollection("activities", other)
    );
  }
  return true;
}

export function encodeThreadHistoryCursor(input: {
  readonly threadId: ThreadId;
  readonly collection: OrchestrationThreadHistoryCollection;
  readonly order: ThreadHistoryCursorOrder;
}): OrchestrationThreadHistoryCursor {
  const payload: ThreadHistoryCursorPayload = {
    version: 1,
    threadId: input.threadId,
    collection: input.collection,
    order: input.order,
  };
  return OrchestrationThreadHistoryCursor.make(
    `v1.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`,
  );
}

export function decodeThreadHistoryCursor(
  cursor: OrchestrationThreadHistoryCursor,
  expected: {
    readonly threadId: ThreadId;
    readonly collection: OrchestrationThreadHistoryCollection;
  },
): ThreadHistoryCursorDecodeResult {
  const separatorIndex = cursor.indexOf(".");
  if (separatorIndex <= 0) {
    return { ok: false, reason: "invalid-cursor" };
  }
  const prefix = cursor.slice(0, separatorIndex);
  if (prefix !== "v1") {
    return {
      ok: false,
      reason: /^v\d+$/.test(prefix) ? "unsupported-version" : "invalid-cursor",
    };
  }

  try {
    const payload: unknown = JSON.parse(
      Buffer.from(cursor.slice(separatorIndex + 1), "base64url").toString("utf8"),
    );
    if (
      !isRecord(payload) ||
      payload.version !== 1 ||
      payload.threadId !== expected.threadId ||
      payload.collection !== expected.collection ||
      !isOrderForCollection(expected.collection, payload.order)
    ) {
      return { ok: false, reason: "invalid-cursor" };
    }
    return { ok: true, order: payload.order };
  } catch {
    return { ok: false, reason: "invalid-cursor" };
  }
}
