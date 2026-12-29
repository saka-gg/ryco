import * as Schema from "effect/Schema";

import { Empty, type CommandDefinition, command } from "../bridge/define.ts";
import { encodeJson } from "../bridge/json.ts";
import { wireDecoder } from "../bridge/unreadable.ts";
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

/** The public half of the push key, base64url, and the Hub enrollment alerts are opened with. */
const PushKey = Schema.Struct({
  publicKey: Schema.String,
  enrollmentId: Schema.NullOr(Schema.String),
}).annotate({ identifier: "PushKeyDescription" });

const Thread = Schema.Struct({ environmentId: Schema.String, threadId: Schema.String });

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
  /**
   * The crashes this device keeps (`diagnostics/fatalErrorRecorder.ts`): one small file in the
   * caches folder, so no backup holds it.
   */
  "crash-log": {
    read: command({
      payload: Empty,
      result: Schema.Struct({ text: Schema.NullOr(Schema.String) }),
    }),
    /** Null removes the file. */
    write: command({
      payload: Schema.Struct({ text: Schema.NullOr(Schema.String) }),
      result: Empty,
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
  /** The system's notifications, and what stands on the app's icon. */
  notifications: {
    readPermission: command({
      payload: Empty,
      result: Schema.Struct({ granted: Schema.Boolean }),
    }),
    /** Shows the system's question the first time; later it answers what was decided. */
    requestPermission: command({
      payload: Empty,
      result: Schema.Struct({ granted: Schema.Boolean }),
    }),
    /** Replaces the kinds of alerts and their buttons. Every button opens the app. */
    setCategories: command({
      payload: Schema.Struct({
        categories: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            actions: Schema.Array(
              Schema.Struct({
                id: Schema.String,
                title: Schema.String,
                /** A field to write in, for a button that takes text. */
                input: Schema.NullOr(
                  Schema.Struct({
                    buttonTitle: Schema.String,
                    placeholder: Schema.String,
                  }).annotate({ identifier: "NotificationInput" }),
                ),
                /** Asks for Face ID or the passcode on a locked phone. */
                authenticationRequired: Schema.Boolean,
                destructive: Schema.Boolean,
              }).annotate({ identifier: "NotificationAction" }),
            ),
          }).annotate({ identifier: "NotificationCategory" }),
        ),
      }),
      result: Empty,
    }),
    /** Posts one of the app's own alerts now; one with the same id is replaced. */
    present: command({
      payload: Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        subtitle: Schema.NullOr(Schema.String),
        body: Schema.String,
        sound: Schema.Boolean,
        categoryId: Schema.String,
        ...Thread.fields,
        kind: Schema.String,
        turnId: Schema.NullOr(Schema.String),
        requestId: Schema.NullOr(Schema.String),
      }),
      result: Empty,
    }),
    /** Registers with APNs. The answer is the device token, in hex. */
    deviceToken: command({ payload: Empty, result: Schema.Struct({ token: Schema.String }) }),
    setBadge: command({ payload: Schema.Struct({ count: Schema.Int }), result: Empty }),
  },
  /**
   * What the app shares with its notification service extension: the push key, whose private half
   * never leaves the Keychain, each machine's badge count and the text of the last alerts.
   */
  "push-key": {
    /** Creates the key when there is none. */
    ensure: command({ payload: Empty, result: PushKey }),
    read: command({ payload: Empty, result: Schema.Struct({ key: Schema.NullOr(PushKey) }) }),
    setRegistration: command({
      payload: Schema.Struct({ enrollmentId: Schema.String, sound: Schema.Boolean }),
      result: Empty,
    }),
    /** Also deletes the text of the alerts it opened. */
    delete: command({ payload: Empty, result: Empty }),
    /** What the thread's last approval or question alert asked, as `alertExcerpts.ts` reads it. */
    readExcerpt: command({ payload: Thread, result: Value }),
    removeExcerpt: command({ payload: Thread, result: Empty }),
    /** Writes the live counts over the ones alerts brought; the badge becomes the sum. */
    setBadgeCounts: command({
      payload: Schema.Struct({
        live: Schema.Record(Schema.String, Schema.Int),
        /** Every other machine's count is dropped. */
        listed: Schema.Array(Schema.String),
      }),
      result: Schema.Struct({ total: Schema.Int }),
    }),
    clearBadge: command({ payload: Empty, result: Empty }),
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
  /**
   * The card of the running agents, in the widget extension. A state is the JSON of
   * `AgentActivityContentState`; times are epoch ms. Its tokens arrive as signals.
   */
  "live-activity": {
    /** The cards that still show work. */
    list: command({
      payload: Empty,
      result: Schema.Struct({
        cards: Schema.Array(
          Schema.Struct({
            activityId: Schema.String,
            updatedAt: Schema.Number,
            staleAt: Schema.NullOr(Schema.Number),
          }).annotate({ identifier: "LiveActivityCard" }),
        ),
      }),
    }),
    start: command({
      payload: Schema.Struct({
        state: Schema.String,
        staleAt: Schema.Number,
        /** Asks for an update token; a card that gets none starts all the same. */
        pushUpdates: Schema.Boolean,
      }),
      result: Schema.Struct({ activityId: Schema.String }),
    }),
    /** Fails for a card that is gone. */
    update: command({
      payload: Schema.Struct({
        activityId: Schema.String,
        state: Schema.String,
        staleAt: Schema.Number,
        updatedAt: Schema.Number,
      }),
      result: Empty,
    }),
    /** Shows `state` until `dismissAt`; without a time the card goes at once. */
    end: command({
      payload: Schema.Struct({
        activityId: Schema.String,
        state: Schema.NullOr(Schema.String),
        dismissAt: Schema.NullOr(Schema.Number),
      }),
      result: Empty,
    }),
    /** Takes away every card, or only those that ended and still show their results. */
    dismissAll: command({
      payload: Schema.Struct({ endedOnly: Schema.Boolean }),
      result: Empty,
    }),
  },
  /** The files the widgets show, in the App Group. Never a secret. */
  widgets: {
    /** The kinds a person put on a Home or Lock Screen, and whether they may name a chat. */
    installed: command({
      payload: Empty,
      result: Schema.Struct({
        /** Null when iOS did not say. */
        kinds: Schema.NullOr(Schema.Array(Schema.String)),
        /** iOS never shows previews of Ryco's notifications ("Show Previews: Never"). */
        hidesPreviews: Schema.Boolean,
      }),
    }),
    /** `encodeWidgetTimeline`'s JSON. The widget shows it at once. */
    writeTimeline: command({
      payload: Schema.Struct({ kind: Schema.String, timeline: Schema.String }),
      result: Empty,
    }),
    /** Null clears every kind. */
    clear: command({
      payload: Schema.Struct({ kind: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, CommandDefinition>>>>;

type Services = typeof HOST_SERVICES;

/**
 * Seconds a call may take before it fails with `HostServiceTimeout`. Without a limit, one answer
 * the host lost would hold a launch, a send or a sign-out for good. Null where no time is too
 * long: a person decides, or the system ends the call itself.
 *
 * The host runs the calls of a store one after the other, so a limit covers the ones ahead too.
 */
export const HOST_CALL_LIMITS_S: {
  readonly [Service in keyof Services]: {
    readonly [Method in keyof Services[Service]]: number | null;
  };
} = {
  storage: { get: 15, set: 15, remove: 15 },
  secrets: { get: 15, set: 15, remove: 15 },
  "device-key": { describe: 15, sign: 15 },
  "device-secrets": { get: 15, set: 15, remove: 15 },
  "client-cache": { execute: 30, run: 30, all: 30 },
  "crash-log": { read: 15, write: 15 },
  // A person signs in there.
  "authorization-browser": { open: null },
  // `get` and `create` show the system's sheet.
  passkeys: { supported: 15, get: null, create: null },
  // Answers when the time is over: that is the call.
  "background-stay": { hold: null },
  notifications: {
    readPermission: 15,
    // A person answers the system's question.
    requestPermission: null,
    setCategories: 15,
    present: 15,
    // APNs answers a registration within seconds; past this the token counts as unavailable.
    deviceToken: 30,
    setBadge: 15,
  },
  "push-key": {
    ensure: 15,
    read: 15,
    setRegistration: 15,
    delete: 15,
    readExcerpt: 15,
    removeExcerpt: 15,
    setBadgeCounts: 15,
    clearBadge: 15,
  },
  // An upload takes as long as the network does; URLSession ends one that stands still.
  attachments: { read: 60, save: 60, upload: null, keepOnly: 60 },
  "live-activity": { list: 15, start: 15, update: 15, end: 15, dismissAll: 15 },
  widgets: { installed: 15, writeTimeline: 15, clear: 15 },
};

/** The host did not answer in time. What it was asked to do may still happen. */
export class HostServiceTimeout extends Error {
  readonly call: string;

  constructor(call: string, seconds: number) {
    super(`${call} did not answer within ${seconds} s.`);
    this.name = "HostServiceTimeout";
    this.call = call;
  }
}

type Limits = Readonly<Record<string, Readonly<Record<string, number | null>>>>;

const TICK_MS = 1_000;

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
    {
      readonly name: string;
      readonly limit: number | null;
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
      waited: number;
    }
  >();

  /**
   * One timer for all calls, which counts the seconds the core ran. A deadline would be wrong:
   * iOS suspends the app, and on return it would have passed before the answer could arrive.
   */
  let ticking = false;
  const tick = () => {
    if (ticking || ![...pending.values()].some((call) => call.limit !== null)) return;
    ticking = true;
    setTimeout(() => {
      ticking = false;
      for (const [id, call] of [...pending]) {
        if (call.limit === null) continue;
        call.waited += 1;
        // One more than the limit, because the first second had begun before the call.
        if (call.waited <= call.limit) continue;
        // Its answer, if one comes, finds nobody.
        pending.delete(id);
        host.cancelService(id);
        call.reject(new HostServiceTimeout(call.name, call.limit));
      }
      tick();
    }, TICK_MS);
  };

  const callable = (name: string, definition: CommandDefinition, limit: number | null) => {
    const decode = wireDecoder(definition.result, `The answer of ${name}`);
    return (payload: unknown, signal?: AbortSignal) => {
      const id = nextId;
      nextId += 1;
      const cancel = () => host.cancelService(id);
      return new Promise<unknown>((resolve, reject) => {
        pending.set(id, { name, limit, resolve, reject, waited: 0 });
        tick();
        host.callService(id, name, encodeJson(payload));
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
      })
        .finally(() => signal?.removeEventListener("abort", cancel))
        .then(decode);
    };
  };

  const limits: Limits = HOST_CALL_LIMITS_S;
  const services = Object.fromEntries(
    Object.entries(HOST_SERVICES).map(([service, methods]) => [
      service,
      Object.fromEntries(
        Object.entries(methods).map(([method, definition]) => [
          method,
          callable(`${service}.${method}`, definition, limits[service]?.[method] ?? null),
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
