import { vi } from "vite-plus/test";

import type { TopicDefinition } from "../../src/bridge/define.ts";
import type { TopicValue } from "../../src/bridge/implement.ts";
import type { CoreMessageKind, CoreMessages, ListDelta } from "../../src/bridge/protocol.ts";
import { startCore } from "../../src/core.ts";
import { callClientCache, createTestClientCache } from "./clientCache.ts";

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

  const post = (message: unknown) => receive(JSON.stringify(message));
  const find = <Kind extends CoreMessageKind>(kind: Kind, id: number) =>
    received.find((message) => message.kind === kind && message.id === id)?.body as
      | CoreMessages[Kind]
      | undefined;

  return {
    received,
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
      return vi.waitFor(() => {
        const result = find("result", id);
        const error = find("error", id);
        if (result === undefined && error === undefined) throw new Error(`${name} did not answer.`);
        return { ...result, ...error };
      });
    },
  };
}

/**
 * The real core in Node, on Node's own fetch, WebSocket and timers, with the
 * host's services in memory. Every value it sends is checked against its
 * contract.
 */
export function startFakeHost(
  stored: { readonly storage?: Map<string, string>; readonly secrets?: Map<string, string> } = {},
) {
  const storage = stored.storage ?? new Map<string, string>();
  const secrets = stored.secrets ?? new Map<string, string>();
  /** Reading one of these fails, until it is taken out again. */
  const unreadable = new Set<string>();
  const client = createBridgeClient();
  const clientCache = createTestClientCache();

  const service = (name: string, payload: { readonly key: string; readonly value?: string }) => {
    const store = name.startsWith("secrets.") ? secrets : storage;
    switch (name.split(".")[1]) {
      case "get":
        return { value: store.get(payload.key) ?? null };
      case "set":
        store.set(payload.key, payload.value!);
        return name.startsWith("secrets.") ? { stored: true } : {};
      case "remove":
        store.delete(payload.key);
        return {};
      default:
        throw new Error(`No service ${name}.`);
    }
  };

  const core = startCore(JSON.stringify({ hostedAppUrl: null }), {
    host: {
      now: () => performance.now(),
      randomUUID: () => crypto.randomUUID(),
      send: client.send,
      callService: (id, name, payload) =>
        queueMicrotask(async () => {
          try {
            if (name.endsWith(".get") && unreadable.has(JSON.parse(payload).key)) {
              throw new Error("It could not be read.");
            }
            const result = name.startsWith("client-cache.")
              ? await callClientCache(clientCache, name, JSON.parse(payload))
              : service(name, JSON.parse(payload));
            client.post({ type: "service-result", id, result });
          } catch (error) {
            client.post({ type: "service-error", id, message: String(error) });
          }
        }),
    },
    contracts: {},
    validateOutput: true,
  });
  client.connect(core.receive);
  return { ...client, storage, secrets, unreadable, dispose: core.dispose };
}
