/**
 * Codex active-turn steering rules. A steer is a `turn/steer` request naming the running turn.
 * Codex accepts it only for a regular turn: a review or a manual compaction refuses it with an
 * `invalid request` error whose data names the turn kind. That refusal is a reason to wait, not
 * a failure: the message stays queued and is sent as the next turn.
 *
 * Pure module: no Effect services, no I/O.
 */

const NOT_STEERABLE_ERROR_INFO = "activeTurnNotSteerable";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The kind of turn a refused `turn/steer` names (`review`, `compact`, or one a newer Codex
 * added), read from the request error's data: `{ codexErrorInfo: { activeTurnNotSteerable:
 * { turnKind } } }`. Undefined for any other error.
 */
export function codexNotSteerableTurnKind(errorData: unknown): string | undefined {
  const info = asRecord(asRecord(errorData)?.codexErrorInfo);
  if (!info || !(NOT_STEERABLE_ERROR_INFO in info)) return undefined;
  const turnKind = asRecord(info[NOT_STEERABLE_ERROR_INFO])?.turnKind;
  return typeof turnKind === "string" && turnKind.length > 0 ? turnKind : "unknown";
}

/** The sentence shown with the deferred message. */
export function codexNotSteerableDetail(turnKind: string): string {
  switch (turnKind) {
    case "compact":
      return "Codex is compacting the conversation. The message stays queued and is sent next.";
    case "review":
      return "Codex is running a review, which can't be steered. The message stays queued and is sent next.";
    default:
      return "Codex can't steer the turn that is running. The message stays queued and is sent next.";
  }
}
