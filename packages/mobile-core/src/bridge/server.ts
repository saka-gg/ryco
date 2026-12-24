import * as Schema from "effect/Schema";

import type { TopicDefinition } from "./define.ts";
import { diffList, duplicateId, jsonEqual } from "./delta.ts";
import { CommandFailure, type Feature, type TopicSource, type TopicValue } from "./implement.ts";
import { encodeJson } from "./json.ts";
import {
  BRIDGE_PROTOCOL_VERSION,
  HostMessage,
  type BridgeError,
  type CoreMessageKind,
  type CoreMessages,
  type ListDelta,
} from "./protocol.ts";

export interface BridgeServerOptions {
  readonly features: ReadonlyArray<Feature>;
  readonly send: (kind: CoreMessageKind, id: number, body: string) => void;
  /** Coalesces a burst of changes into one delta per subscription. */
  readonly scheduleFrame: (callback: () => void) => void;
  readonly onSignal: (name: string, payload: unknown) => void;
  readonly onServiceReply: (
    id: number,
    reply: { readonly result: unknown } | { readonly error: string },
  ) => void;
  readonly epoch: string;
  readonly contracts: Readonly<Record<string, string>>;
  readonly logError: (message: string, error: unknown) => void;
  /**
   * Checks every outgoing value against its contract. On in tests; off in the
   * app, where the types already hold and a whole list would be walked again.
   */
  readonly validateOutput?: boolean;
}

export interface BridgeServer {
  /** Announces the core. The host sends nothing before it. */
  readonly start: () => void;
  readonly receive: (json: string) => void;
  /** Ends every subscription and command. */
  readonly dispose: () => void;
}

interface ActiveSubscription {
  readonly topic: string;
  readonly definition: TopicDefinition;
  readonly source: TopicSource<TopicDefinition>;
  stop: () => void;
  value: TopicValue<TopicDefinition>;
  seq: number;
  scheduled: boolean;
}

const decodeHostMessage = Schema.decodeUnknownSync(Schema.fromJsonString(HostMessage));

const INTERNAL_MESSAGE = "Something went wrong. Try again.";

function wireErrorOf(error: unknown): BridgeError {
  return error instanceof CommandFailure
    ? { code: error.code, message: error.message }
    : { code: "internal", message: INTERNAL_MESSAGE };
}

const invalidRequest = (message: string): BridgeError => ({ code: "invalid-request", message });

export function createBridgeServer(options: BridgeServerOptions): BridgeServer {
  const topics = new Map<
    string,
    { readonly definition: TopicDefinition; readonly open: Feature["topics"][string] }
  >();
  const commands = new Map<
    string,
    {
      readonly definition: Feature["contract"]["commands"][string];
      readonly run: Feature["commands"][string];
    }
  >();
  for (const { contract, topics: openers, commands: runners } of options.features) {
    for (const [key, definition] of Object.entries(contract.topics)) {
      const name = `${contract.name}.${key}`;
      if (topics.has(name)) throw new Error(`Bridge topic ${name} is defined twice.`);
      topics.set(name, { definition, open: openers[key]! });
    }
    for (const [key, definition] of Object.entries(contract.commands)) {
      const name = `${contract.name}.${key}`;
      if (commands.has(name)) throw new Error(`Bridge command ${name} is defined twice.`);
      commands.set(name, { definition, run: runners[key]! });
    }
  }

  const subscriptions = new Map<number, ActiveSubscription>();
  const running = new Map<number, AbortController>();

  const send = <Kind extends CoreMessageKind>(kind: Kind, id: number, body: CoreMessages[Kind]) =>
    options.send(kind, id, encodeJson(body));

  const checkOutput = (name: string, schema: Schema.Codec<unknown, unknown>, value: unknown) => {
    if (!options.validateOutput) return;
    try {
      Schema.encodeUnknownSync(schema)(value);
    } catch (cause) {
      throw new Error(`${name} does not match its contract.`, { cause });
    }
  };

  const readValue = (subscription: Pick<ActiveSubscription, "definition" | "source" | "topic">) => {
    const value = subscription.source.read();
    if (options.validateOutput) {
      checkOutput(`${subscription.topic} state`, subscription.definition.state, value.state);
      for (const [name, { item }] of Object.entries(subscription.definition.lists)) {
        for (const row of value.lists[name]!) {
          checkOutput(`${subscription.topic} ${name} row ${row.id}`, item, row);
        }
      }
    }
    return value;
  };

  const sendSnapshot = (id: number, subscription: ActiveSubscription) => {
    for (const [name, rows] of Object.entries(subscription.value.lists)) {
      const duplicate = duplicateId(rows);
      if (duplicate !== null) {
        throw new Error(`${subscription.topic} ${name} holds the row ${duplicate} twice.`);
      }
    }
    send("snapshot", id, {
      seq: subscription.seq,
      state: subscription.value.state,
      lists: subscription.value.lists,
    });
  };

  const endSubscription = (id: number) => {
    const subscription = subscriptions.get(id);
    if (!subscription) return;
    subscriptions.delete(id);
    subscription.stop();
  };

  const failSubscription = (id: number, topic: string, error: unknown) => {
    options.logError(`Topic ${topic} failed.`, error);
    endSubscription(id);
    send("failed", id, { error: wireErrorOf(error) });
  };

  const publish = (id: number, subscription: ActiveSubscription) => {
    subscription.scheduled = false;
    if (subscriptions.get(id) !== subscription) return;
    try {
      const previous = subscription.value;
      const next = readValue(subscription);
      const lists: Record<string, ListDelta> = {};
      let listsChanged = false;
      for (const [name, definition] of Object.entries(subscription.definition.lists)) {
        const delta = diffList(previous.lists[name]!, next.lists[name]!, definition);
        if (delta === null) continue;
        if (delta.splice !== undefined) {
          const duplicate = duplicateId(next.lists[name]!);
          if (duplicate !== null) {
            throw new Error(`${subscription.topic} ${name} holds the row ${duplicate} twice.`);
          }
        }
        lists[name] = delta;
        listsChanged = true;
      }
      const stateChanged = !jsonEqual(previous.state, next.state);
      subscription.value = next;
      if (!stateChanged && !listsChanged) return;
      subscription.seq += 1;
      send("delta", id, {
        seq: subscription.seq,
        ...(stateChanged ? { state: next.state } : {}),
        ...(listsChanged ? { lists } : {}),
      });
    } catch (error) {
      failSubscription(id, subscription.topic, error);
    }
  };

  const subscribe = (id: number, topic: string, rawParams: unknown) => {
    if (subscriptions.has(id)) {
      options.logError(`Subscription ${id} is already open.`, topic);
      return;
    }
    const entry = topics.get(topic);
    if (entry === undefined) {
      send("failed", id, { error: invalidRequest(`Unknown topic ${topic}.`) });
      return;
    }
    let params: unknown;
    try {
      params = Schema.decodeUnknownSync(entry.definition.params)(rawParams);
    } catch (error) {
      options.logError(`Topic ${topic} got unreadable parameters.`, error);
      send("failed", id, { error: invalidRequest(`Unreadable parameters for ${topic}.`) });
      return;
    }
    let subscription: ActiveSubscription | null = null;
    try {
      const source = entry.open(params);
      const { definition } = entry;
      const opened: ActiveSubscription = {
        topic,
        definition,
        source,
        stop: () => undefined,
        value: { state: {}, lists: {} },
        seq: 0,
        scheduled: false,
      };
      subscription = opened;
      subscriptions.set(id, opened);
      // Subscribed before the first read, so nothing between the two is lost.
      opened.stop = source.subscribe(() => {
        if (opened.scheduled) return;
        opened.scheduled = true;
        options.scheduleFrame(() => publish(id, opened));
      });
      opened.value = readValue(opened);
      sendSnapshot(id, opened);
    } catch (error) {
      if (subscription === null) {
        options.logError(`Topic ${topic} failed to open.`, error);
        send("failed", id, { error: wireErrorOf(error) });
      } else {
        failSubscription(id, topic, error);
      }
    }
  };

  const runCommand = async (id: number, name: string, rawPayload: unknown) => {
    const entry = commands.get(name);
    if (entry === undefined) {
      send("error", id, { error: invalidRequest(`Unknown command ${name}.`) });
      return;
    }
    let payload: unknown;
    try {
      payload = Schema.decodeUnknownSync(entry.definition.payload)(rawPayload);
    } catch (error) {
      options.logError(`Command ${name} got an unreadable payload.`, error);
      send("error", id, { error: invalidRequest(`Unreadable payload for ${name}.`) });
      return;
    }
    const controller = new AbortController();
    running.set(id, controller);
    try {
      const value = await entry.run(payload, { signal: controller.signal });
      // A cancelled command already answered.
      if (running.get(id) !== controller) return;
      checkOutput(`${name} result`, entry.definition.result, value);
      send("result", id, { value });
    } catch (error) {
      if (running.get(id) !== controller) return;
      if (!(error instanceof CommandFailure)) options.logError(`Command ${name} failed.`, error);
      send("error", id, { error: wireErrorOf(error) });
    } finally {
      if (running.get(id) === controller) running.delete(id);
    }
  };

  const cancel = (id: number) => {
    const controller = running.get(id);
    if (controller === undefined) return;
    running.delete(id);
    // Answered at once: a command that ignores its signal must not hold the caller.
    send("error", id, { error: { code: "cancelled", message: "Cancelled." } });
    controller.abort();
  };

  return {
    start: () =>
      send("ready", 0, {
        protocol: BRIDGE_PROTOCOL_VERSION,
        epoch: options.epoch,
        contracts: options.contracts,
      }),
    receive: (json) => {
      let message: HostMessage;
      try {
        message = decodeHostMessage(json);
      } catch (error) {
        options.logError("The host sent an unreadable message.", error);
        return;
      }
      switch (message.type) {
        case "command":
          void runCommand(message.id, message.name, message.payload);
          return;
        case "cancel":
          cancel(message.id);
          return;
        case "subscribe":
          subscribe(message.id, message.topic, message.params);
          return;
        case "unsubscribe":
          endSubscription(message.id);
          return;
        case "resync": {
          const subscription = subscriptions.get(message.id);
          if (subscription === undefined) return;
          subscription.seq += 1;
          try {
            subscription.value = readValue(subscription);
            sendSnapshot(message.id, subscription);
          } catch (error) {
            failSubscription(message.id, subscription.topic, error);
          }
          return;
        }
        case "signal":
          options.onSignal(message.name, message.payload);
          return;
        case "service-result":
          options.onServiceReply(message.id, { result: message.result });
          return;
        case "service-error":
          options.onServiceReply(message.id, { error: message.message });
          return;
      }
    },
    dispose: () => {
      for (const id of [...subscriptions.keys()]) endSubscription(id);
      for (const controller of running.values()) controller.abort();
      running.clear();
    },
  };
}
