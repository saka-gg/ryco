import * as Schema from "effect/Schema";

/**
 * The envelope between the native host and this core. Bump it when a message
 * below changes shape: the host refuses a core that speaks another version.
 * What individual topics and commands carry is versioned by the per-feature
 * contract fingerprints in `ready` instead.
 */
export const BRIDGE_PROTOCOL_VERSION = 1;

/** Failures any command can end in, beside the ones it declares. */
export const BRIDGE_ERROR_CODES = [
  /** The host asked for something this core does not know, or sent a payload it cannot read. */
  "invalid-request",
  "cancelled",
  "internal",
] as const;
export type BridgeErrorCode = (typeof BRIDGE_ERROR_CODES)[number];

export interface BridgeError {
  readonly code: string;
  /** A plain sentence that may be shown to the person. */
  readonly message: string;
}

/** Host to core, one JSON document per `receive` call. */
export const HostMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("command"),
    id: Schema.Number,
    name: Schema.String,
    payload: Schema.Unknown,
  }),
  Schema.Struct({ type: Schema.Literal("cancel"), id: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal("subscribe"),
    id: Schema.Number,
    topic: Schema.String,
    params: Schema.Unknown,
  }),
  Schema.Struct({ type: Schema.Literal("unsubscribe"), id: Schema.Number }),
  /** The host missed or could not apply a message, or the person asked again after `failed`. */
  Schema.Struct({ type: Schema.Literal("resync"), id: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal("signal"),
    name: Schema.String,
    payload: Schema.Unknown,
  }),
  Schema.Struct({
    type: Schema.Literal("service-result"),
    id: Schema.Number,
    result: Schema.Unknown,
  }),
  Schema.Struct({
    type: Schema.Literal("service-error"),
    id: Schema.Number,
    message: Schema.String,
  }),
]);
export type HostMessage = typeof HostMessage.Type;

/** `order.splice(at, remove, ...insert)` on the list's ids. Ids that leave the order are dropped. */
export interface OrderSplice {
  readonly at: number;
  readonly remove: number;
  readonly insert: ReadonlyArray<string>;
}

/** Applied in this order: upsert, append, splice. */
export interface ListDelta {
  readonly upsert?: ReadonlyArray<{ readonly id: string }>;
  readonly append?: ReadonlyArray<{
    readonly id: string;
    readonly field: string;
    readonly text: string;
  }>;
  readonly splice?: OrderSplice;
}

/**
 * Core to host. Each message is sent as `host.send(kind, id, body)`: the kind
 * and the command or subscription id stay outside the JSON, so the host picks
 * the type to decode into without parsing the body twice.
 */
export interface CoreMessages {
  /** Once per core instance, before anything else. */
  readonly ready: {
    readonly protocol: number;
    /** Fresh per core instance. A host must drop what an instance it stopped still sends. */
    readonly epoch: string;
    /** Feature name to contract fingerprint; empty when the core runs unbundled. */
    readonly contracts: Readonly<Record<string, string>>;
  };
  readonly result: { readonly value: unknown };
  readonly error: { readonly error: BridgeError };
  /** The whole value; `seq` restarts the subscription's numbering. */
  readonly snapshot: {
    readonly seq: number;
    readonly state: unknown;
    readonly lists: Readonly<Record<string, ReadonlyArray<{ readonly id: string }>>>;
  };
  /** Applies only on top of `seq - 1`; anything else means the host must `resync`. */
  readonly delta: {
    readonly seq: number;
    readonly state?: unknown;
    readonly lists?: Readonly<Record<string, ListDelta>>;
  };
  /**
   * The value cannot be had right now: a source that threw, or a request that
   * cannot be read. The subscription goes on, with a `snapshot` once a later change
   * or a `resync` succeeds. Every `resync` is answered with one of the two.
   */
  readonly failed: { readonly error: BridgeError };
}
export type CoreMessageKind = keyof CoreMessages;
