import * as Schema from "effect/Schema";

import { Empty, type CommandDefinition, command } from "../bridge/define.ts";
import { encodeJson } from "../bridge/json.ts";

/**
 * What the core asks of the platform, by service. Each group is a Swift
 * protocol in RycoRuntime (`Services/`), which mirrors the interface of the same
 * job in `packages/client-runtime/src/platform/index.ts`. Bytes travel as
 * base64.
 */
const Key = Schema.Struct({ key: Schema.String });
const Value = Schema.Struct({ value: Schema.NullOr(Schema.String) });

/** One SQL statement and a value for each `?` in it: text, a number or null. */
const Statement = Schema.Struct({
  sql: Schema.String,
  params: Schema.Array(Schema.Unknown),
});

/** A key pair in the Secure Enclave (or the Keychain where there is none). */
const DeviceKey = Schema.Struct({
  /** ES256 public key, X9.63 uncompressed. */
  publicKey: Schema.String,
  hardwareBacked: Schema.Boolean,
}).annotate({ identifier: "DeviceKeyDescription" });

export const HOST_SERVICES = {
  /** `KVService`: preferences and saved records. Never a secret. */
  storage: {
    get: command({ payload: Key, result: Value }),
    set: command({
      payload: Schema.Struct({ key: Schema.String, value: Schema.String }),
      result: Empty,
    }),
    remove: command({ payload: Key, result: Empty }),
  },
  /** `SecretKVService`: the Keychain. */
  secrets: {
    get: command({ payload: Key, result: Value }),
    set: command({
      payload: Schema.Struct({ key: Schema.String, value: Schema.String }),
      /** False when the Keychain refused; the caller then keeps nothing. */
      result: Schema.Struct({ stored: Schema.Boolean }),
    }),
    remove: command({ payload: Key, result: Empty }),
  },
  /** The device's signing key, behind `DpopSignerService`. */
  "device-key": {
    describe: command({ payload: Empty, result: DeviceKey }),
    sign: command({
      payload: Schema.Struct({ message: Schema.String }),
      /** Raw `r || s` over SHA-256 of the message. */
      result: Schema.Struct({ signature: Schema.String }),
    }),
  },
  /**
   * The SQLite file behind `persistence/snapshotDb.ts`, which owns its tables. One connection;
   * calls run in order. Text and numbers only.
   */
  "client-cache": {
    execute: command({ payload: Schema.Struct({ sql: Schema.String }), result: Empty }),
    run: command({ payload: Statement, result: Empty }),
    all: command({
      payload: Statement,
      result: Schema.Struct({
        rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      }),
    }),
  },
  /** `NativeAuthorizationService.openSystemBrowser`. */
  "authorization-browser": {
    open: command({
      payload: Schema.Struct({ url: Schema.String, callbackUri: Schema.String }),
      result: Schema.Struct({
        outcome: Schema.Literals(["success", "cancel", "dismiss", "locked"]).annotate({
          identifier: "AuthorizationBrowserOutcome",
        }),
        url: Schema.NullOr(Schema.String),
      }),
    }),
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, CommandDefinition>>>>;

type Services = typeof HOST_SERVICES;

export type HostServices = {
  readonly [Service in keyof Services]: {
    readonly [
      Method in keyof Services[Service]
    ]: Services[Service][Method] extends CommandDefinition<infer Payload, infer Result>
      ? (payload: Payload["Type"]) => Promise<Result["Type"]>
      : never;
  };
};

/** Typed calls into the host over the bridge, each answered once. */
export function createHostServices(
  callService: (id: number, name: string, payload: string) => void,
): {
  readonly services: HostServices;
  readonly settle: (
    id: number,
    reply: { readonly result: unknown } | { readonly error: string },
  ) => void;
} {
  let nextId = 1;
  const pending = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  const callable = (name: string, definition: CommandDefinition) => (payload: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      pending.set(id, { resolve, reject });
      callService(id, name, encodeJson(payload));
    }).then((value) => Schema.decodeUnknownSync(definition.result)(value));

  const services = Object.fromEntries(
    Object.entries(HOST_SERVICES).map(([service, methods]) => [
      service,
      Object.fromEntries(
        Object.entries(methods).map(([method, definition]) => [
          method,
          callable(`${service}.${method}`, definition),
        ]),
      ),
    ]),
  ) as unknown as HostServices;

  return {
    services,
    settle: (id, reply) => {
      const call = pending.get(id);
      if (call === undefined) return;
      pending.delete(id);
      if ("error" in reply) call.reject(new Error(reply.error));
      else call.resolve(reply.result);
    },
  };
}
