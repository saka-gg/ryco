import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

import { vi } from "vite-plus/test";

import type { TopicDefinition } from "../../src/bridge/define.ts";
import type { TopicValue } from "../../src/bridge/implement.ts";
import type { CoreMessageKind, CoreMessages, ListDelta } from "../../src/bridge/protocol.ts";
import { startCore, type CoreConfig } from "../../src/core.ts";
import type { SnapshotDbHandle } from "../../src/persistence/snapshotDb.ts";
import { callClientCache, createTestClientCache } from "./clientCache.ts";
import { PATIENCE_MS } from "./eventually.ts";

type Row = { readonly id: string };

/** Applies a delta the way the native side does, and refuses what it would refuse. */
export function applyListDelta(rows: ReadonlyArray<Row>, delta: ListDelta): ReadonlyArray<Row> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of delta.upsert ?? []) byId.set(row.id, row);
  for (const { id, field, text } of delta.append ?? []) {
    const row = byId.get(id) as Record<string, unknown> | undefined;
    if (row === undefined) throw new Error(`Append to the unknown row ${id}.`);
    byId.set(id, { ...row, id, [field]: `${row[field] as string}${text}` });
  }
  const order = rows.map((row) => row.id);
  if (delta.splice) order.splice(delta.splice.at, delta.splice.remove, ...delta.splice.insert);
  return order.map((id) => {
    const row = byId.get(id);
    if (row === undefined) throw new Error(`The order names the unknown row ${id}.`);
    return row;
  });
}

interface Received {
  readonly kind: CoreMessageKind;
  readonly id: number;
  readonly body: unknown;
}

/** The native side of the bridge, in memory: it keeps what each subscription shows. */
export function createBridgeClient() {
  const received: Received[] = [];
  const subscriptions = new Map<
    number,
    { seq: number; state: unknown; lists: Record<string, ReadonlyArray<Row>> }
  >();
  let receive: (json: string) => void = () => {
    throw new Error("Not connected.");
  };
  let nextId = 1;
  /** Runs after each message of the core. */
  const watchers = new Set<() => void>();

  const post = (message: unknown) => receive(JSON.stringify(message));
  const find = <Kind extends CoreMessageKind>(kind: Kind, id: number) =>
    received.find((message) => message.kind === kind && message.id === id)?.body as
      | CoreMessages[Kind]
      | undefined;

  /** Resolves with what `check` returns after the first message for which it does not throw. */
  const until = <Value>(check: () => Value): Promise<Value> =>
    new Promise((resolve, reject) => {
      let last: unknown;
      const look = () => {
        try {
          const value = check();
          end();
          resolve(value);
        } catch (error) {
          last = error;
        }
      };
      const giveUp = setTimeout(() => {
        end();
        reject(last);
      }, PATIENCE_MS);
      const end = () => {
        clearTimeout(giveUp);
        watchers.delete(look);
      };
      watchers.add(look);
      look();
    });

  return {
    received,
    until,
    post,
    connect: (target: (json: string) => void) => {
      receive = target;
    },
    send: (kind: string, id: number, json: string) => {
      const body = JSON.parse(json);
      received.push({ kind: kind as CoreMessageKind, id, body });
      if (kind === "snapshot") {
        const { seq, state, lists } = body as CoreMessages["snapshot"];
        subscriptions.set(id, { seq, state, lists: { ...lists } });
      } else if (kind === "delta") {
        const delta = body as CoreMessages["delta"];
        const current = subscriptions.get(id);
        if (current === undefined || delta.seq !== current.seq + 1) {
          throw new Error(`Subscription ${id} missed a delta.`);
        }
        current.seq = delta.seq;
        if ("state" in delta) current.state = delta.state;
        for (const [name, change] of Object.entries(delta.lists ?? {})) {
          current.lists[name] = applyListDelta(current.lists[name]!, change);
        }
      }
      for (const look of [...watchers]) look();
    },
    find,
    subscribe: (topic: string, params: unknown): number => {
      const id = nextId;
      nextId += 1;
      post({ type: "subscribe", id, topic, params });
      return id;
    },
    value: <Topic extends TopicDefinition>(id: number) => {
      const value = subscriptions.get(id);
      if (value === undefined) throw new Error(`Subscription ${id} has no snapshot yet.`);
      return value as TopicValue<Topic> & { readonly seq: number };
    },
    run: async (name: string, payload: unknown) => {
      const id = nextId;
      nextId += 1;
      post({ type: "command", id, name, payload });
      return until(() => {
        const result = find("result", id);
        const error = find("error", id);
        if (result === undefined && error === undefined) throw new Error(`${name} did not answer.`);
        return { ...result, ...error };
      });
    },
  };
}

/** A build without a Hub. */
export const DIRECT_ONLY = {
  hostedAppUrl: null,
  hub: null,
  variant: "production",
  appVersion: "1.0.0",
  buildNumber: "42",
  deviceLabel: "Test phone",
  push: null,
} as const satisfies typeof CoreConfig.Type;

type ServiceAnswer = Promise<Record<string, unknown>> | Record<string, unknown>;

interface ServicePayload {
  readonly count: number;
  readonly environmentId: string;
  readonly threadId: string;
  readonly enrollmentId: string;
  readonly live: Readonly<Record<string, number>>;
  readonly categories: ReadonlyArray<{ readonly id: string }>;
  readonly key: string;
  readonly value: string;
  readonly message: string;
  readonly url: string;
  readonly name: string;
  readonly base64: string;
  readonly reference: string;
  readonly references: ReadonlyArray<string>;
  readonly uploadId: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly sql: string;
  readonly params: Array<string | number | null>;
  readonly text?: string | null;
  readonly activityId: string;
  readonly state: string;
  readonly endedOnly: boolean;
  readonly pushUpdates: boolean;
  readonly kind: string;
  readonly timeline: string;
}

/** What the person does on the sign-in page: the URL it ends with, or null when they close it. */
export type SignInPage = (url: string) => string | null | Promise<string | null>;

export interface FakeHostOptions {
  /** What the crash log's file holds. */
  readonly crashLog?: { text: string | null };
  readonly config?: typeof CoreConfig.Type;
  readonly storage?: Map<string, string>;
  readonly secrets?: Map<string, string>;
  readonly deviceSecrets?: Map<string, string>;
  readonly deviceKey?: FakeDeviceKey;
  readonly clientCache?: SnapshotDbHandle;
  readonly alerts?: ReturnType<typeof createFakePhoneAlerts>;
  readonly widgets?: ReturnType<typeof createFakeWidgets>;
  readonly signInPage?: SignInPage;
  /** The files earlier launches left, by reference. Later ones go into the host's `files`. */
  readonly files?: Map<string, StoredFile>;
}

interface StoredFile {
  readonly mimeType: string;
  readonly base64: string;
}

interface UploadRequest {
  readonly uploadId: string;
  readonly reference: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

export type FakeDeviceKey = ReturnType<typeof createFakeDeviceKey>;

/** A P-256 key that answers as the Secure Enclave's does. */
export function createFakeDeviceKey(hardwareBacked = true) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    describe: () => ({
      // The last 65 bytes of the SPKI encoding are the X9.63 point.
      publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-65).toString("base64"),
      hardwareBacked,
    }),
    sign: (message: string) => ({
      signature: sign("sha256", Buffer.from(message, "base64"), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64"),
    }),
  };
}

/** Settles with `value` once the core cancels the call. */
const cancelled = <Value>(signal: AbortSignal, value: Value) =>
  new Promise<Value>((resolve) => {
    signal.addEventListener("abort", () => resolve(value), { once: true });
  });

/** What the phone keeps for notifications. It outlives a launch; a test may change it. */
export function createFakePhoneAlerts() {
  return {
    granted: true,
    token: "a1".repeat(32),
    /** The badge on the icon; null until something set it. */
    badge: null as number | null,
    key: null as { readonly publicKey: string; enrollmentId: string | null } | null,
    /** Text the extension left, by thread id. */
    excerpts: new Map<string, string>(),
    presented: [] as Array<Readonly<Record<string, unknown>>>,
    categories: [] as ReadonlyArray<{ readonly id: string }>,
    /** Answers the system's question; a test replaces it. */
    ask: async (): Promise<boolean> => true,
  };
}

/** The widgets on the phone's screens, what was written for them, and its cards. */
export function createFakeWidgets(installed: ReadonlyArray<string> = []) {
  return {
    installed: new Set(installed),
    /** Whether iOS answers which widgets are on a screen. */
    answers: true,
    /** iOS: "Show Previews: Never". */
    hidesPreviews: false,
    timelines: new Map<string, unknown>(),
    cards: new Map<string, unknown>(),
    started: 0,
    /** Whether the last card asked for push updates. */
    asksForPush: false,
  };
}

/**
 * The real core in Node, on Node's own fetch, WebSocket and timers, with the
 * host's services in memory. Every value it sends is checked against its
 * contract.
 */
export function startFakeHost(options: FakeHostOptions = {}) {
  const storage = options.storage ?? new Map<string, string>();
  const secrets = options.secrets ?? new Map<string, string>();
  const deviceSecrets = options.deviceSecrets ?? new Map<string, string>();
  const crashLog = options.crashLog ?? { text: null };
  const deviceKey = options.deviceKey ?? createFakeDeviceKey();
  /** Reading one of these fails, until it is taken out again. */
  const unreadable = new Set<string>();
  /** Writing or removing one of these fails, until it is taken out again. */
  const unwritable = new Set<string>();
  /** Calls the core may still cancel. */
  const running = new Map<number, AbortController>();
  /** Ends each background stay the core holds, as iOS does when the time is up. */
  const stays = new Set<() => void>();
  const client = createBridgeClient();
  const clientCache = options.clientCache ?? createTestClientCache();
  const alerts = options.alerts ?? createFakePhoneAlerts();
  const widgets = options.widgets ?? createFakeWidgets();
  const files = options.files ?? new Map<string, StoredFile>();
  const earlierFiles = [...files.keys()];
  /** Runs before a picked file is read; a test can make it wait. */
  const beforeRead = vi.fn(async () => {});
  /** How the machine's file endpoint answers; a test replaces it. */
  const upload = vi.fn(async (_upload: UploadRequest) => ({ status: 200, body: "{}" }));

  const store = (values: Map<string, string>, written: Record<string, unknown>) => ({
    get: ({ key }: ServicePayload) => {
      if (unreadable.has(key)) throw new Error("It could not be read.");
      return { value: values.get(key) ?? null };
    },
    set: ({ key, value }: ServicePayload) => {
      if (unwritable.has(key)) throw new Error("It could not be written.");
      values.set(key, value);
      return written;
    },
    remove: ({ key }: ServicePayload) => {
      if (unwritable.has(key)) throw new Error("It could not be removed.");
      values.delete(key);
      return {};
    },
  });
  const services: Record<
    string,
    Record<string, (payload: ServicePayload, signal: AbortSignal) => ServiceAnswer>
  > = {
    storage: store(storage, {}),
    secrets: store(secrets, { stored: true }),
    "device-secrets": store(deviceSecrets, {}),
    "device-key": {
      describe: deviceKey.describe,
      sign: ({ message }) => deviceKey.sign(message),
    },
    "authorization-browser": {
      open: ({ url }, signal) =>
        Promise.race([
          Promise.resolve(options.signInPage?.(url) ?? null).then((answer) =>
            answer === null
              ? { outcome: "cancel", url: null }
              : { outcome: "success", url: answer },
          ),
          cancelled(signal, { outcome: "cancel", url: null }),
        ]),
    },
    "client-cache": Object.fromEntries(
      ["execute", "run", "all"].map((method) => [
        method,
        (payload: ServicePayload) =>
          callClientCache(clientCache, `client-cache.${method}`, payload),
      ]),
    ),
    attachments: {
      read: async ({ reference }) => {
        await beforeRead();
        const file = files.get(reference);
        if (file === undefined) throw new Error("The file is gone.");
        return { ...file };
      },
      save: ({ name, base64 }) => {
        const reference = `picked/${files.size}-${name}`;
        files.set(reference, { mimeType: "application/octet-stream", base64 });
        return { reference };
      },
      upload: (payload) => upload(payload),
      keepOnly: ({ references }) => {
        for (const reference of earlierFiles) {
          if (!references.includes(reference)) files.delete(reference);
        }
        return {};
      },
    },
    "crash-log": {
      read: () => ({ text: crashLog.text }),
      write: ({ text }) => {
        crashLog.text = text ?? null;
        return {};
      },
    },
    notifications: {
      readPermission: () => ({ granted: alerts.granted }),
      requestPermission: async () => {
        alerts.granted = await alerts.ask();
        return { granted: alerts.granted };
      },
      setCategories: ({ categories }) => {
        alerts.categories = categories;
        return {};
      },
      present: (payload) => {
        alerts.presented.push({ ...payload });
        return {};
      },
      deviceToken: () => ({ token: alerts.token }),
      setBadge: ({ count }) => {
        alerts.badge = count;
        return {};
      },
    },
    "push-key": {
      ensure: () => {
        alerts.key ??= {
          publicKey: randomBytes(32).toString("base64url"),
          enrollmentId: null,
        };
        return { ...alerts.key };
      },
      read: () => ({ key: alerts.key }),
      setRegistration: ({ enrollmentId }) => {
        if (alerts.key === null) throw new Error("There is no key.");
        alerts.key.enrollmentId = enrollmentId;
        return {};
      },
      delete: () => {
        alerts.key = null;
        alerts.excerpts.clear();
        return {};
      },
      readExcerpt: ({ threadId }) => ({ value: alerts.excerpts.get(threadId) ?? null }),
      removeExcerpt: ({ threadId }) => {
        alerts.excerpts.delete(threadId);
        return {};
      },
      setBadgeCounts: ({ live }) => {
        alerts.badge = Object.values(live).reduce((sum, count) => sum + count, 0);
        return { total: alerts.badge };
      },
      clearBadge: () => {
        alerts.badge = 0;
        return {};
      },
    },
    "live-activity": {
      list: () => ({
        cards: [...widgets.cards.keys()].map((activityId) => ({
          activityId,
          updatedAt: 0,
          staleAt: null,
        })),
      }),
      start: ({ state, pushUpdates }) => {
        widgets.asksForPush = pushUpdates;
        const activityId = `card-${(widgets.started += 1)}`;
        widgets.cards.set(activityId, JSON.parse(state));
        return { activityId };
      },
      update: ({ activityId, state }) => {
        if (!widgets.cards.has(activityId)) throw new Error("The card is gone.");
        widgets.cards.set(activityId, JSON.parse(state));
        return {};
      },
      end: ({ activityId }) => {
        widgets.cards.delete(activityId);
        return {};
      },
      dismissAll: ({ endedOnly }) => {
        if (!endedOnly) widgets.cards.clear();
        return {};
      },
    },
    widgets: {
      installed: () => ({
        kinds: widgets.answers ? [...widgets.installed] : null,
        hidesPreviews: widgets.hidesPreviews,
      }),
      writeTimeline: ({ kind, timeline }) => {
        widgets.timelines.set(kind, JSON.parse(timeline));
        return {};
      },
      clear: ({ kind }) => {
        if (kind === null) widgets.timelines.clear();
        else widgets.timelines.delete(kind);
        return {};
      },
    },
    passkeys: { supported: () => ({ supported: false }) },
    "background-stay": {
      hold: async (_payload, signal) => {
        let expire = () => {};
        const expired = new Promise<{ end: string }>((resolve) => {
          expire = () => resolve({ end: "expired" });
        });
        stays.add(expire);
        try {
          return await Promise.race([expired, cancelled(signal, { end: "released" })]);
        } finally {
          stays.delete(expire);
        }
      },
    },
  };

  const answer = async (id: number, name: string, payload: string) => {
    const [service = "", method = ""] = name.split(".");
    const controller = new AbortController();
    running.set(id, controller);
    try {
      const call = services[service]?.[method];
      if (call === undefined) throw new Error(`No service ${name}.`);
      const result = await call(JSON.parse(payload), controller.signal);
      client.post({ type: "service-result", id, result });
    } catch (error) {
      client.post({ type: "service-error", id, message: String(error) });
    } finally {
      running.delete(id);
    }
  };

  const core = startCore(JSON.stringify(options.config ?? DIRECT_ONLY), {
    host: {
      now: () => performance.now(),
      randomUUID: () => crypto.randomUUID(),
      send: client.send,
      callService: (id, name, payload) => queueMicrotask(() => void answer(id, name, payload)),
      cancelService: (id) => running.get(id)?.abort(),
      showRemoteFrame: () => undefined,
    },
    contracts: {},
    validateOutput: true,
  });
  client.connect(core.receive);
  return {
    ...client,
    storage,
    secrets,
    deviceSecrets,
    deviceKey,
    clientCache,
    unreadable,
    unwritable,
    stays,
    alerts,
    widgets,
    files,
    beforeRead,
    upload,
    signal: (name: string, payload: unknown) => client.post({ type: "signal", name, payload }),
    dispose: core.dispose,
  };
}
