import * as Schema from "effect/Schema";

import { Empty, type TopicDefinition } from "./define.ts";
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
import { describeUnreadable, loggableError, wireDecoder } from "./unreadable.ts";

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
  readonly open: () => TopicSource<TopicDefinition>;
  /** Null until the source opened and could be subscribed to. */
  connected: { readonly source: TopicSource<TopicDefinition>; readonly stop: () => void } | null;
  /** What the host shows; null when it needs a snapshot: at first and after a failure. */
  value: TopicValue<TopicDefinition> | null;
  /** The host was told of a failure and has had no snapshot since. */
  failed: boolean;
  seq: number;
  scheduled: boolean;
}

const decodeHostMessage = wireDecoder(Schema.fromJsonString(HostMessage), "The message");

const INTERNAL_MESSAGE = "Something went wrong. Try again.";

const invalidRequest = (message: string): BridgeError => ({ code: "invalid-request", message });

/** The host asked for something this core cannot read; the message says what. */
class InvalidRequest extends Error {}

const NO_TOPIC: TopicDefinition = { params: Empty, state: Empty, lists: {} };

function wireErrorOf(error: unknown): BridgeError {
  if (error instanceof InvalidRequest) return invalidRequest(error.message);
  return error instanceof CommandFailure
    ? { code: error.code, message: error.message }
    : { code: "internal", message: INTERNAL_MESSAGE };
}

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
      // oxlint-disable-next-line eslint/preserve-caught-error -- The cause quotes the value, and whoever logs an error logs its cause.
      throw new Error(`${name} does not match its contract (${describeUnreadable(cause)}).`);
    }
  };

  const readValue = (
    subscription: ActiveSubscription,
    source: TopicSource<TopicDefinition>,
  ): TopicValue<TopicDefinition> => {
    const value = source.read();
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

  const refuseDuplicates = (
    topic: string,
    list: string,
    rows: TopicValue<TopicDefinition>["lists"][string],
  ) => {
    const duplicate = duplicateId(rows);
    if (duplicate !== null) throw new Error(`${topic} ${list} holds the row ${duplicate} twice.`);
  };

  const endSubscription = (id: number) => {
    const subscription = subscriptions.get(id);
    if (!subscription) return;
    subscriptions.delete(id);
    subscription.connected?.stop();
  };

  const connect = (id: number, subscription: ActiveSubscription) => {
    const source = subscription.open();
    // Subscribed before the first read, so nothing between the two is lost.
    const stop = source.subscribe(() => {
      if (subscription.scheduled) return;
      subscription.scheduled = true;
      options.scheduleFrame(() => {
        subscription.scheduled = false;
        if (subscriptions.get(id) === subscription) publish(id, subscription);
      });
    });
    return (subscription.connected = { source, stop });
  };

  const sendSnapshot = (id: number, subscription: ActiveSubscription) => {
    const { source } = subscription.connected ?? connect(id, subscription);
    const value = readValue(subscription, source);
    for (const [name, rows] of Object.entries(value.lists)) {
      refuseDuplicates(subscription.topic, name, rows);
    }
    send("snapshot", id, { seq: subscription.seq + 1, state: value.state, lists: value.lists });
    subscription.seq += 1;
    subscription.value = value;
    subscription.failed = false;
  };

  const sendDelta = (
    id: number,
    subscription: ActiveSubscription,
    source: TopicSource<TopicDefinition>,
    previous: TopicValue<TopicDefinition>,
  ) => {
    const next = readValue(subscription, source);
    const lists: Record<string, ListDelta> = {};
    let listsChanged = false;
    for (const [name, definition] of Object.entries(subscription.definition.lists)) {
      const delta = diffList(previous.lists[name]!, next.lists[name]!, definition);
      if (delta === null) continue;
      if (delta.splice !== undefined) {
        refuseDuplicates(subscription.topic, name, next.lists[name]!);
      }
      lists[name] = delta;
      listsChanged = true;
    }
    const stateChanged = !jsonEqual(previous.state, next.state);
    if (stateChanged || listsChanged) {
      send("delta", id, {
        seq: subscription.seq + 1,
        ...(stateChanged ? { state: next.state } : {}),
        ...(listsChanged ? { lists } : {}),
      });
      subscription.seq += 1;
    }
    subscription.value = next;
  };

  /**
   * Brings the host up to date. A failure is reported and does not end the
   * subscription: its next change, or the host's `resync`, tries again and
   * answers with a snapshot. While it lasts, changes stay silent (a chat that
   * streams would report it with every token) and a `resync` always gets an
   * answer.
   */
  const publish = (id: number, subscription: ActiveSubscription, asked = false) => {
    try {
      const { connected, value } = subscription;
      if (asked || connected === null || value === null) sendSnapshot(id, subscription);
      else sendDelta(id, subscription, connected.source, value);
    } catch (error) {
      subscription.value = null;
      if (subscription.failed && !asked) return;
      subscription.failed = true;
      options.logError(`Topic ${subscription.topic} failed.`, loggableError(error));
      send("failed", id, { error: wireErrorOf(error) });
    }
  };

  const subscribe = (id: number, topic: string, rawParams: unknown) => {
    if (subscriptions.has(id)) {
      options.logError(`Subscription ${id} is already open.`, topic);
      return;
    }
    const entry = topics.get(topic);
    const subscription: ActiveSubscription = {
      topic,
      definition: entry?.definition ?? NO_TOPIC,
      // Read here so that a request that cannot be read fails like everything else.
      open: () => {
        if (entry === undefined) throw new InvalidRequest(`Unknown topic ${topic}.`);
        let params: unknown;
        try {
          params = Schema.decodeUnknownSync(entry.definition.params)(rawParams);
        } catch (cause) {
          throw new InvalidRequest(
            `Unreadable parameters for ${topic} (${describeUnreadable(cause)}).`,
          );
        }
        return entry.open(params);
      },
      connected: null,
      value: null,
      failed: false,
      seq: -1,
      scheduled: false,
    };
    subscriptions.set(id, subscription);
    publish(id, subscription, true);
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
      options.logError(`Command ${name} got an unreadable payload.`, describeUnreadable(error));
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
      if (!(error instanceof CommandFailure)) {
        options.logError(`Command ${name} failed.`, loggableError(error));
      }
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
          if (subscription !== undefined) publish(message.id, subscription, true);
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
