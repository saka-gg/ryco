/**
 * Staging-only node -> Hub control contract. Deliberately not registered in RelayFrame or
 * advertised by the node. It carries no project/thread coordinates, identity or message text.
 */
export const SELECTED_STATUS_RELAY_FEATURE = "ryco.selected-status.v1";
export const SELECTED_STATUS_RELAY_TYPE = "node.selected-status.publication";
export const SELECTED_STATUS_RELAY_MAX_BYTES = 512;

const states = [
  "idle",
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "unknown",
] as const;
const isSelectedStatus = (value: unknown): value is SelectedStatus =>
  states.some((state) => state === value);
const grantPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type SelectedStatus = (typeof states)[number];
export type SelectedStatusPublication =
  | { readonly type: "withdraw"; readonly grantId: string }
  | {
      readonly type: "status";
      readonly grantId: string;
      readonly observation: {
        readonly state: SelectedStatus;
        /** Unix seconds, not milliseconds. */
        readonly observedAt: number;
        readonly revision: number;
      };
    };
export interface SelectedStatusRelayFrame {
  readonly type: typeof SELECTED_STATUS_RELAY_TYPE;
  readonly publication: SelectedStatusPublication;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOnly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Reflect.ownKeys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

/** Invoke only after the control byte cap and normal relay transport authentication. */
export function parseSelectedStatusNodeFrame(
  input: unknown,
  context: {
    readonly sender: "node" | "hub" | "client";
    readonly advertisedByNode: readonly string[];
    readonly acknowledgedByHub: readonly string[];
  },
): SelectedStatusRelayFrame | null {
  if (
    context.sender !== "node" ||
    !context.advertisedByNode.includes(SELECTED_STATUS_RELAY_FEATURE) ||
    !context.acknowledgedByHub.includes(SELECTED_STATUS_RELAY_FEATURE) ||
    !isRecord(input) ||
    !hasOnly(input, ["type", "publication"]) ||
    input.type !== SELECTED_STATUS_RELAY_TYPE
  )
    return null;

  const publication = input.publication;
  if (!isRecord(publication)) return null;
  const { grantId, type, observation } = publication;
  if (typeof grantId !== "string" || !grantPattern.test(grantId)) return null;
  if (type === "withdraw" && hasOnly(publication, ["type", "grantId"])) {
    return { type: SELECTED_STATUS_RELAY_TYPE, publication: { type, grantId } };
  }
  if (
    type !== "status" ||
    !hasOnly(publication, ["type", "grantId", "observation"]) ||
    !isRecord(observation) ||
    !hasOnly(observation, ["state", "observedAt", "revision"])
  )
    return null;

  const { state, observedAt, revision } = observation;
  if (
    !isSelectedStatus(state) ||
    typeof observedAt !== "number" ||
    !Number.isSafeInteger(observedAt) ||
    observedAt < 0 ||
    observedAt > 253402300799 ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision <= 0
  )
    return null;

  return {
    type: SELECTED_STATUS_RELAY_TYPE,
    publication: {
      type,
      grantId,
      observation: { state, observedAt, revision },
    },
  };
}
