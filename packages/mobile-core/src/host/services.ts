import * as Schema from "effect/Schema";

import { Empty, type CommandDefinition, command } from "../bridge/define.ts";
import { encodeJson } from "../bridge/json.ts";
import type { NativeHost } from "./native.ts";

/**
 * What the core asks of the platform, by service. Each group is a Swift
 * protocol in RycoRuntime (`Services/`), which mirrors the interface of the same
 * job in `packages/client-runtime/src/platform/index.ts`. Bytes travel as
 * base64.
 */
const Key = Schema.Struct({ key: Schema.String });
const Reference = Schema.Struct({ reference: Schema.String });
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

const PasskeyRequest = Schema.Struct({
  /** A WebAuthn options document (`platform/passkeyTranscript.ts`), as JSON. */
  request: Schema.String,
});

const PasskeyResult = Schema.Struct({
  /** The credential as WebAuthn JSON; null when the ceremony failed. */
  response: Schema.NullOr(Schema.String),
  /** One of the codes `mapNativePasskeyError` knows; null when it worked. */
  error: Schema.NullOr(Schema.String),
});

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
   * The relay encryption's keys and trust records: a Keychain service of its
   * own, readable only while the device is unlocked and never carried to
   * another one (docs/relay-e2ee-protocol.md §6.3). Any refusal is an error.
   */
  "device-secrets": {
    get: command({ payload: Key, result: Value }),
    set: command({
      payload: Schema.Struct({ key: Schema.String, value: Schema.String }),
      result: Empty,
    }),
    remove: command({ payload: Key, result: Empty }),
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
  /** `NativeAuthorizationService.openSystemBrowser`. Cancelling the call closes the sheet. */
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
  /** The system's passkey sheet. Cancelling a call closes it. */
  passkeys: {
    supported: command({
      payload: Empty,
      result: Schema.Struct({ supported: Schema.Boolean }),
    }),
    get: command({ payload: PasskeyRequest, result: PasskeyResult }),
    create: command({ payload: PasskeyRequest, result: PasskeyResult }),
  },
  /** Background time that keeps the Hub's connections through a short app switch. */
  "background-stay": {
    /** Holds the time and answers once it is over; cancelling the call gives it back. */
    hold: command({
      payload: Empty,
      result: Schema.Struct({
        end: Schema.Literals(["refused", "expired", "released"]).annotate({
          identifier: "BackgroundStayEnd",
        }),
      }),
    }),
  },
  /**
   * `AttachmentFilesService`: files a person picked, kept in the app's container. A reference is
   * a path relative to it. An upload's progress arrives as the signal `upload-progress`.
   */
  attachments: {
    read: command({
      payload: Reference,
      result: Schema.Struct({ mimeType: Schema.String, base64: Schema.String }),
    }),
    save: command({
      payload: Schema.Struct({ name: Schema.String, base64: Schema.String }),
      result: Reference,
    }),
    /** Runs beside other calls; cancelling the call ends it. `uploadId` names it in its progress. */
    upload: command({
      payload: Schema.Struct({
        uploadId: Schema.String,
        reference: Schema.String,
        url: Schema.String,
        headers: Schema.Record(Schema.String, Schema.String),
      }),
      result: Schema.Struct({ status: Schema.Int, body: Schema.String }),
    }),
    /** Deletes the files of earlier launches but these. */
    keepOnly: command({
      payload: Schema.Struct({ references: Schema.Array(Schema.String) }),
      result: Empty,
    }),
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, CommandDefinition>>>>;

type Services = typeof HOST_SERVICES;

export type HostServices = {
  readonly [Service in keyof Services]: {
    readonly [
      Method in keyof Services[Service]
    ]: Services[Service][Method] extends CommandDefinition<infer Payload, infer Result>
      ? /** Aborting `signal` asks the host to end the call early; the host still answers it. */
        (payload: Payload["Type"], signal?: AbortSignal) => Promise<Result["Type"]>
      : never;
  };
};

/** Typed calls into the host over the bridge, each answered once. */
export function createHostServices(host: Pick<NativeHost, "callService" | "cancelService">): {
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
  const callable =
    (name: string, definition: CommandDefinition) => (payload: unknown, signal?: AbortSignal) => {
      const id = nextId;
      nextId += 1;
      const cancel = () => host.cancelService(id);
      return new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        host.callService(id, name, encodeJson(payload));
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
      })
        .finally(() => signal?.removeEventListener("abort", cancel))
        .then((value) => Schema.decodeUnknownSync(definition.result)(value));
    };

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
