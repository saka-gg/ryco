import {
  AGENT_CONTROL_WS_METHODS,
  ORCHESTRATION_WS_METHODS,
  PROJECT_COPY_WS_METHODS,
  ThreadId,
  WS_METHODS,
} from "@ryco/contracts";
import { isUnknownUnionMember, UnknownUnionMember } from "@ryco/contracts/base-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { fakeSocketPlatform, type FakeWebSocket } from "../../test/fakeWebSocket.ts";
import { WsAgentControlRpcGroup } from "@ryco/contracts/agent-control-rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as Stream from "effect/Stream";
import { makeProjectCopyRpcProtocolClient } from "./projectCopyRpcClient.ts";
import { type RpcRequestAdmission, type WsProtocolLifecycleHandlers } from "./protocol.ts";
import { resetRequestLatencyStateForTests } from "./requestLatencyState.ts";
import {
  getWsConnectionStatus,
  resetWsConnectionStateForTests,
  WS_RECONNECT_STABLE_AFTER_MS,
} from "./wsConnectionState.ts";
import { setRetryJitterForTests } from "./retryJitter.ts";
import {
  disconnectedSubscriptionRetryDelayMs,
  DISCONNECTED_SUBSCRIPTION_MAX_DELAY_MS,
  isResponseTooLargeError,
  isUnsupportedRpcError,
  RESYNC_SUBSCRIPTION_MAX_DELAY_MS,
  resyncSubscriptionRetryDelayMs,
  RpcRequestAbortedError,
  WsTransport,
} from "./wsTransport.ts";

const sockets: FakeWebSocket[] = [];
const transports: WsTransport[] = [];

function connect(
  admit: () => RpcRequestAdmission,
  subscribeAdmissionChanges?: WsProtocolLifecycleHandlers["subscribeAdmissionChanges"],
): WsTransport {
  const transport = new WsTransport("ws://relay.test/relay", fakeSocketPlatform(sockets), {
    preserveSocketPath: true,
    shouldReconnect: () => false,
    recordConnectionState: false,
    authorizeRequest: () => admit(),
    ...(subscribeAdmissionChanges ? { subscribeAdmissionChanges } : {}),
  });
  transports.push(transport);
  return transport;
}

// The Agent Control group rides the connection's socket through its own client.
const makeAgentControlClient = RpcClient.make(WsAgentControlRpcGroup);

function subscribeProposals(
  transport: WsTransport,
  onError: () => void,
  retryDelay = 5,
): () => void {
  return transport.withClient(makeAgentControlClient).subscribe(
    (client) => client[AGENT_CONTROL_WS_METHODS.subscribeProposals]({}),
    () => undefined,
    { onError, retryDelay, tag: AGENT_CONTROL_WS_METHODS.subscribeProposals },
  );
}

function proposalRequests(socket: FakeWebSocket) {
  return socket
    .requests()
    .filter((request) => request.tag === AGENT_CONTROL_WS_METHODS.subscribeProposals);
}

beforeEach(() => {
  sockets.length = 0;
  resetRequestLatencyStateForTests();
  resetWsConnectionStateForTests();
});

afterEach(async () => {
  await Promise.allSettled(transports.map((transport) => transport.dispose()));
  transports.length = 0;
  vi.restoreAllMocks();
});

describe("WsTransport subscriptions refused before sending", () => {
  it.each(["awaiting-session", "awaiting-acknowledgement"] as const)(
    "keep waiting while refused for now (%s) and start once admitted",
    async (refusal) => {
      let admission: RpcRequestAdmission = refusal;
      const admit = vi.fn(() => admission);
      const transport = connect(admit);
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      sockets[0]!.open();
      const onError = vi.fn();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      const stop = subscribeProposals(transport, onError);
      // Refused locally, then retried without ending the subscription.
      await vi.waitFor(() => expect(admit.mock.calls.length).toBeGreaterThanOrEqual(3));
      expect(proposalRequests(sockets[0]!)).toHaveLength(0);
      expect(onError).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();

      admission = "allowed";
      await vi.waitFor(() => expect(proposalRequests(sockets[0]!)).toHaveLength(1));
      expect(onError).not.toHaveBeenCalled();
      stop();
    },
  );

  it("wakes immediately when admission changes without bypassing the request gate", async () => {
    let admission: RpcRequestAdmission = "awaiting-session";
    const listeners = new Set<() => void>();
    const admit = vi.fn(() => admission);
    const transport = connect(admit, (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    const stop = subscribeProposals(transport, vi.fn(), 4_000);
    await vi.waitFor(() => expect(admit).toHaveBeenCalledOnce());

    for (const listener of listeners) listener();
    await vi.waitFor(() => expect(admit).toHaveBeenCalledTimes(2));
    expect(proposalRequests(sockets[0]!)).toHaveLength(0);

    admission = "allowed";
    for (const listener of listeners) listener();
    await vi.waitFor(() => expect(proposalRequests(sockets[0]!)).toHaveLength(1));
    stop();
    await vi.waitFor(() => expect(listeners.size).toBe(0));
  });

  it("does not lose an admission change before the refusal is observed", async () => {
    const listeners = new Set<() => void>();
    let admission: RpcRequestAdmission = "awaiting-session";
    const transport = connect(
      () => {
        const current = admission;
        if (current === "awaiting-session") {
          admission = "allowed";
          for (const listener of listeners) listener();
        }
        return current;
      },
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    );
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    const stop = subscribeProposals(transport, vi.fn(), 4_000);
    await vi.waitFor(() => expect(proposalRequests(sockets[0]!)).toHaveLength(1));
    stop();
  });

  it.each(["unsubscribe", "dispose"] as const)(
    "releases an admission wait on %s",
    async (action) => {
      const listeners = new Set<() => void>();
      const admit = vi.fn((): RpcRequestAdmission => "awaiting-session");
      const transport = connect(admit, (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      });
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      sockets[0]!.open();
      const stop = subscribeProposals(transport, vi.fn(), 4_000);
      await vi.waitFor(() => expect(admit).toHaveBeenCalledOnce());
      if (action === "unsubscribe") stop();
      else await transport.dispose();
      await vi.waitFor(() => expect(listeners.size).toBe(0));
      expect(proposalRequests(sockets[0]!)).toHaveLength(0);
    },
  );

  it("end at once when the request is refused for good", async () => {
    const admit = vi.fn((): RpcRequestAdmission => "forbidden");
    const transport = connect(admit);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const onError = vi.fn();

    const stop = subscribeProposals(transport, onError);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    // The hook learns that the subscription ended, never the failure itself.
    expect(onError).toHaveBeenCalledWith();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(admit).toHaveBeenCalledOnce();
    expect(proposalRequests(sockets[0]!)).toHaveLength(0);
    stop();
  });
});

describe("WsTransport request dispatch", () => {
  it("writes a subscription's request within the task that starts it, before any timer runs", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    // The first subscription waits for the session's client; later ones find it ready.
    const stopFirst = transport.subscribe(
      (client) => client[WS_METHODS.subscribeTerminalEvents]({}),
      () => undefined,
      { tag: WS_METHODS.subscribeTerminalEvents },
    );
    await vi.waitFor(() =>
      expect(
        sockets[0]!
          .requests()
          .filter((request) => request.tag === WS_METHODS.subscribeTerminalEvents),
      ).toHaveLength(1),
    );

    const stop = subscribeProposals(transport, vi.fn());
    // Only microtasks run here: no timer fires and no later task starts.
    for (let turn = 0; turn < 1_000; turn += 1) await Promise.resolve();
    expect(proposalRequests(sockets[0]!)).toHaveLength(1);
    stop();
    stopFirst();
  });
});

describe("WsTransport resync failures", () => {
  it("grows the retry delay for back-to-back resyncs up to a cap", () => {
    expect(
      [0, 1, 2, 3, 4, 5, 6, 40].map((count) => resyncSubscriptionRetryDelayMs(250, count)),
    ).toEqual([250, 500, 1_000, 2_000, 4_000, 8_000, 8_000, RESYNC_SUBSCRIPTION_MAX_DELAY_MS]);
  });

  it("resubscribes after a server resync request with backoff and one warning", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0]!;
    socket.open();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const stop = transport.subscribe(
      (client) => client[WS_METHODS.subscribeTerminalEvents]({ replay: "metadata" }),
      () => undefined,
      { retryDelay: 25, tag: WS_METHODS.subscribeTerminalEvents },
    );
    const requests = () =>
      socket.requests().filter((request) => request.tag === WS_METHODS.subscribeTerminalEvents);
    const arrivals: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await vi.waitFor(() => expect(requests()).toHaveLength(attempt), { timeout: 2_000 });
      arrivals.push(Date.now());
      expect(requests().at(-1)?.payload).toEqual({ replay: "metadata" });
      socket.reply({
        _tag: "Exit",
        requestId: requests().at(-1)!.id,
        exit: {
          _tag: "Failure",
          cause: [
            {
              _tag: "Fail",
              error: {
                _tag: "TerminalSubscriptionResyncError",
                reason: "slowConsumer",
                capacity: 256,
              },
            },
          ],
        },
      });
    }
    await vi.waitFor(() => expect(requests()).toHaveLength(5), { timeout: 2_000 });
    arrivals.push(Date.now());
    // Delays of 25, 50, 100 and 200 ms: each retry waits about twice as long as the last.
    expect(arrivals[4]! - arrivals[3]!).toBeGreaterThanOrEqual(180);
    expect(arrivals[4]! - arrivals[3]!).toBeGreaterThan(arrivals[1]! - arrivals[0]!);
    expect(
      warn.mock.calls.filter(
        ([message]) => message === "WebSocket RPC subscription resynchronizing",
      ),
    ).toHaveLength(1);
    stop();
  });

  it("backs off resubscribing an orchestration stream whose live queue overflowed", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0]!;
    socket.open();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const stop = transport.subscribe(
      (client) =>
        client[ORCHESTRATION_WS_METHODS.subscribeThread]({ threadId: ThreadId.make("thread-1") }),
      () => undefined,
      { retryDelay: 25, tag: ORCHESTRATION_WS_METHODS.subscribeThread },
    );
    const requests = () =>
      socket
        .requests()
        .filter((request) => request.tag === ORCHESTRATION_WS_METHODS.subscribeThread);
    const arrivals: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await vi.waitFor(() => expect(requests()).toHaveLength(attempt), { timeout: 2_000 });
      arrivals.push(Date.now());
      socket.reply({
        _tag: "Exit",
        requestId: requests().at(-1)!.id,
        exit: {
          _tag: "Failure",
          cause: [
            {
              _tag: "Fail",
              error: {
                _tag: "OrchestrationGetSnapshotError",
                message:
                  "Orchestration thread live event queue overflowed; reconnect to resynchronize",
              },
            },
          ],
        },
      });
    }
    await vi.waitFor(() => expect(requests()).toHaveLength(5), { timeout: 2_000 });
    arrivals.push(Date.now());
    // Delays of 25, 50, 100 and 200 ms: each retry waits about twice as long as the last.
    expect(arrivals[4]! - arrivals[3]!).toBeGreaterThanOrEqual(180);
    expect(arrivals[4]! - arrivals[3]!).toBeGreaterThan(arrivals[1]! - arrivals[0]!);
    expect(
      warn.mock.calls.filter(
        ([message]) => message === "WebSocket RPC subscription resynchronizing",
      ),
    ).toHaveLength(1);
    stop();
  });
});

describe("WsTransport clean stream ends", () => {
  beforeEach(() => {
    setRetryJitterForTests({ enabled: false });
  });

  afterEach(() => {
    setRetryJitterForTests(null);
  });

  it("reopens a subscription after a Done cause encoded as a schema error", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    const onError = vi.fn();
    const listener = vi.fn();
    let attempts = 0;
    const stop = transport.subscribe(
      () =>
        ++attempts === 1
          ? Stream.fail(new Error('SchemaError(Expected array {"_tag":"Done"} ~effect/Cause/Done'))
          : Stream.make("recovered"),
      listener,
      { onError, retryDelay: 25 },
    );
    await vi.waitFor(() => expect(listener).toHaveBeenCalledWith("recovered"));
    expect(onError).not.toHaveBeenCalled();
    stop();
  });

  it("reopens a subscription the node interrupted on its way down", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0]!;
    socket.open();
    const onError = vi.fn();
    const stop = transport.subscribe(
      (client) => client[WS_METHODS.subscribeTerminalEvents]({}),
      () => undefined,
      { onError, retryDelay: 5, tag: WS_METHODS.subscribeTerminalEvents },
    );
    const requests = () =>
      socket.requests().filter((request) => request.tag === WS_METHODS.subscribeTerminalEvents);
    await vi.waitFor(() => expect(requests()).toHaveLength(1));
    socket.reply({
      _tag: "Exit",
      requestId: requests()[0]!.id,
      exit: { _tag: "Failure", cause: [{ _tag: "Interrupt", fiberId: 1 }] },
    });
    await vi.waitFor(() => expect(requests()).toHaveLength(2));
    expect(onError).not.toHaveBeenCalled();
    stop();
  });

  it("backs off resubscribing a stream the server keeps ending", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0]!;
    socket.open();
    const stop = transport.subscribe(
      (client) => client[WS_METHODS.subscribeTerminalEvents]({}),
      () => undefined,
      { retryDelay: 25, tag: WS_METHODS.subscribeTerminalEvents },
    );
    const requests = () =>
      socket.requests().filter((request) => request.tag === WS_METHODS.subscribeTerminalEvents);
    const arrivals: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await vi.waitFor(() => expect(requests()).toHaveLength(attempt), { timeout: 2_000 });
      arrivals.push(Date.now());
      socket.reply({
        _tag: "Exit",
        requestId: requests().at(-1)!.id,
        exit: { _tag: "Success", value: null },
      });
    }
    await vi.waitFor(() => expect(requests()).toHaveLength(5), { timeout: 2_000 });
    arrivals.push(Date.now());
    // Delays of 25, 50, 100 and 200 ms: each resubscribe waits about twice as long as the last.
    expect(arrivals[4]! - arrivals[3]!).toBeGreaterThanOrEqual(180);
    expect(arrivals[4]! - arrivals[3]!).toBeGreaterThan(arrivals[1]! - arrivals[0]!);
    stop();
  });
});

describe("WsTransport stream chunks", () => {
  it("delivers every value of one server chunk in a single pass", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    const delivered: string[] = [];
    const stop = transport.subscribe(
      (client) => client[WS_METHODS.subscribeTerminalEvents]({}),
      (event) => {
        if (isUnknownUnionMember(event) || event.type !== "output") return;
        if (delivered.length === 0) {
          // Batching consumers (one store commit per chunk) run after the pass.
          void Promise.resolve().then(() => delivered.push("after-chunk"));
        }
        delivered.push(event.data);
      },
      { tag: WS_METHODS.subscribeTerminalEvents },
    );
    await vi.waitFor(() =>
      expect(
        sockets[0]!
          .requests()
          .filter((request) => request.tag === WS_METHODS.subscribeTerminalEvents),
      ).toHaveLength(1),
    );
    const request = sockets[0]!
      .requests()
      .find((candidate) => candidate.tag === WS_METHODS.subscribeTerminalEvents)!;
    const output = (data: string) => ({
      threadId: "thread-1",
      terminalId: "default",
      createdAt: "2026-10-01T00:00:00.000Z",
      type: "output",
      data,
    });
    sockets[0]!.reply({
      _tag: "Chunk",
      requestId: request.id,
      values: [output("a"), output("b"), output("c")],
    });

    await vi.waitFor(() => expect(delivered).toEqual(["a", "b", "c", "after-chunk"]));
    stop();
  });

  it("keeps a stream past what a newer node added instead of ending it", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    const delivered: unknown[] = [];
    const onError = vi.fn();
    const stop = transport.subscribe(
      (client) =>
        client[ORCHESTRATION_WS_METHODS.subscribeThread]({ threadId: ThreadId.make("thread-1") }),
      (item) => delivered.push(item),
      { onError, tag: ORCHESTRATION_WS_METHODS.subscribeThread },
    );
    const request = await vi.waitFor(() => {
      const found = sockets[0]!
        .requests()
        .find((candidate) => candidate.tag === ORCHESTRATION_WS_METHODS.subscribeThread);
      expect(found).toBeDefined();
      return found!;
    });
    const futureEvent = {
      sequence: 8,
      eventId: "event-8",
      aggregateKind: "thread",
      aggregateId: "thread-1",
      occurredAt: "2026-10-22T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "thread.teleported",
      payload: { to: "elsewhere" },
    };
    sockets[0]!.reply({
      _tag: "Chunk",
      requestId: request.id,
      values: [
        { kind: "resumed", fromSequence: 7 },
        { kind: "event", event: futureEvent },
        { kind: "snapshot-page", rows: [] },
      ],
    });
    sockets[0]!.reply({
      _tag: "Chunk",
      requestId: request.id,
      values: [{ kind: "resumed", fromSequence: 8 }],
    });

    await vi.waitFor(() => expect(delivered).toHaveLength(4));
    expect(delivered).toEqual([
      { kind: "resumed", fromSequence: 7 },
      {
        kind: "event",
        event: Object.assign(new UnknownUnionMember("type", "thread.teleported"), {
          sequence: 8,
          aggregateKind: "thread",
          aggregateId: "thread-1",
        }),
      },
      new UnknownUnionMember("kind", "snapshot-page"),
      { kind: "resumed", fromSequence: 8 },
    ]);
    expect(onError).not.toHaveBeenCalled();
    stop();
  });

  it("classifies the failures a subscription can fall back from", () => {
    expect(isUnsupportedRpcError("Unknown request tag: orchestration.subscribeThreadWindow")).toBe(
      true,
    );
    expect(
      isResponseTooLargeError(
        new Error("The response exceeded the largest message this connection can carry."),
      ),
    ).toBe(true);
    expect(isUnsupportedRpcError(new Error("Failed to load bounded history"))).toBe(false);
  });
});

describe("WsTransport unary requests", () => {
  it("withdraws a request whose signal aborts and tells the server", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    const controller = new AbortController();
    const pending = transport.request((client) => client[WS_METHODS.serverGetConfig]({}), {
      signal: controller.signal,
    });
    await vi.waitFor(() =>
      expect(
        sockets[0]!.requests().filter((request) => request.tag === WS_METHODS.serverGetConfig),
      ).toHaveLength(1),
    );
    const request = sockets[0]!
      .requests()
      .find((candidate) => candidate.tag === WS_METHODS.serverGetConfig)!;
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    await vi.waitFor(() =>
      expect(
        sockets[0]!.sent
          .map(
            (frame) => JSON.parse(frame) as { readonly _tag: string; readonly requestId?: string },
          )
          .some((message) => message._tag === "Interrupt" && message.requestId === request.id),
      ).toBe(true),
    );
  });
});

describe("WsTransport clients of another group", () => {
  it("carries their requests on the same socket beside the app's own", async () => {
    const transport = connect(() => "allowed");
    const copy = transport.withClient(makeProjectCopyRpcProtocolClient);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();

    const imports = copy.request((client) => client[PROJECT_COPY_WS_METHODS.listImports]({}));
    const summary = transport.request((client) => client[WS_METHODS.serverGetConfig]({}));
    const sent = (tag: string) => sockets[0]!.requests().find((candidate) => candidate.tag === tag);
    await vi.waitFor(() => {
      expect(sent(PROJECT_COPY_WS_METHODS.listImports)).toBeDefined();
      expect(sent(WS_METHODS.serverGetConfig)).toBeDefined();
    });
    // A second call reuses the session's copy client.
    const again = copy.request((client) => client[PROJECT_COPY_WS_METHODS.listImports]({}));
    await vi.waitFor(() =>
      expect(
        sockets[0]!
          .requests()
          .filter((request) => request.tag === PROJECT_COPY_WS_METHODS.listImports),
      ).toHaveLength(2),
    );
    expect(sockets).toHaveLength(1);

    for (const request of sockets[0]!
      .requests()
      .filter((candidate) => candidate.tag === PROJECT_COPY_WS_METHODS.listImports)) {
      sockets[0]!.reply({
        _tag: "Exit",
        requestId: request.id,
        exit: { _tag: "Success", value: { imports: [] } },
      });
    }
    await expect(imports).resolves.toEqual({ imports: [] });
    await expect(again).resolves.toEqual({ imports: [] });
    sockets[0]!.reply({
      _tag: "Exit",
      requestId: sent(WS_METHODS.serverGetConfig)!.id,
      exit: { _tag: "Failure", cause: [{ _tag: "Die", defect: "config unavailable" }] },
    });
    await expect(summary).rejects.toBeDefined();
  });
});

describe("WsTransport socket URL providers", () => {
  it("abandons a URL request that never answers and starts a fresh attempt", async () => {
    const signals: AbortSignal[] = [];
    const transport = new WsTransport(
      (signal) => {
        if (signal) signals.push(signal);
        if (signals.length === 1) {
          // The token request reached a server that never answers it.
          return new Promise<string>(() => undefined);
        }
        return Promise.resolve("ws://node.test/ws");
      },
      fakeSocketPlatform(sockets),
      {
        recordConnectionState: false,
        urlProviderTimeoutMs: 20,
        getReconnectDelayMs: () => 0,
      },
    );
    transports.push(transport);

    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
  });
});

describe("WsTransport request abort", () => {
  const sentFrames = (socket: FakeWebSocket) =>
    socket.sent.map(
      (frame) => JSON.parse(frame) as { readonly _tag: string; readonly requestId?: unknown },
    );

  it("never sends a request whose signal is already aborted", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    const controller = new AbortController();
    controller.abort();

    await expect(
      transport.request((client) => client[WS_METHODS.serverGetConfig]({}), {
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(RpcRequestAbortedError);
    expect(sockets[0]!.requests()).toHaveLength(0);
  });

  it("interrupts a running request on the server when its signal aborts", async () => {
    const transport = connect(() => "allowed");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.open();
    const controller = new AbortController();

    const pending = transport.request((client) => client[WS_METHODS.serverGetConfig]({}), {
      signal: controller.signal,
    });
    const outcome = expect(pending).rejects.toBeInstanceOf(RpcRequestAbortedError);
    await vi.waitFor(() => expect(sockets[0]!.requests()).toHaveLength(1));
    const requestId = sockets[0]!.requests()[0]!.id;

    controller.abort();

    await outcome;
    // The client tells the server to stop working on it.
    await vi.waitFor(() =>
      expect(
        sentFrames(sockets[0]!).some(
          (frame) => frame._tag === "Interrupt" && String(frame.requestId) === String(requestId),
        ),
      ).toBe(true),
    );
  });
});

describe("WsTransport reconnect wakes", () => {
  /** A test-controlled wake source that records the listeners it holds. */
  function wakeSource() {
    const listeners = new Set<(delayMs: number) => void>();
    const source = {
      listeners,
      subscriptions: 0,
      subscribe(listener: (delayMs: number) => void) {
        source.subscriptions += 1;
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      wake(delayMs: number) {
        for (const listener of Array.from(listeners)) listener(delayMs);
      },
    };
    return source;
  }

  function reconnecting(
    url: string | (() => Promise<string>),
    options: {
      readonly delayMs?: number;
      readonly wake?: ReturnType<typeof wakeSource>;
    } = {},
  ): WsTransport {
    const transport = new WsTransport(url, fakeSocketPlatform(sockets), {
      preserveSocketPath: true,
      recordConnectionState: false,
      getReconnectDelayMs: () => options.delayMs ?? 60_000,
      ...(options.wake === undefined ? {} : { subscribeReconnectWake: options.wake.subscribe }),
    });
    transports.push(transport);
    return transport;
  }

  /** Open the first socket, then drop it so a reconnect delay starts. */
  async function dropFirstSocket(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    sockets[0]!.open();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(0);
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries at once when woken during a long delay", async () => {
    const wake = wakeSource();
    reconnecting("ws://relay.test/relay", { wake });
    await dropFirstSocket();
    expect(wake.listeners.size).toBe(1);

    wake.wake(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
    // The listener left with the delay it served.
    expect(wake.listeners.size).toBe(0);
  });

  it("retries after the wake's own delay", async () => {
    const wake = wakeSource();
    reconnecting("ws://relay.test/relay", { wake });
    await dropFirstSocket();

    wake.wake(500);
    await vi.advanceTimersByTimeAsync(499);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
  });

  it("never lengthens a delay that ends before the wake's", async () => {
    const wake = wakeSource();
    reconnecting("ws://relay.test/relay", { delayMs: 300, wake });
    await dropFirstSocket();

    wake.wake(1_000);
    await vi.advanceTimersByTimeAsync(299);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    expect(wake.listeners.size).toBe(0);
  });

  it("listens only while a delay is pending", async () => {
    const wake = wakeSource();
    reconnecting("ws://relay.test/relay", { wake });
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.open();
    await vi.advanceTimersByTimeAsync(0);

    expect(wake.listeners.size).toBe(0);
    wake.wake(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(1);
  });

  it("makes one attempt for two wakes during one delay", async () => {
    const wake = wakeSource();
    reconnecting("ws://relay.test/relay", { wake });
    await dropFirstSocket();
    const listener = Array.from(wake.listeners)[0]!;

    listener(100);
    // Only the first wake of a delay counts, even through a listener still held.
    listener(0);
    wake.wake(0);
    await vi.advanceTimersByTimeAsync(99);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(2);
    expect(wake.subscriptions).toBe(1);
  });

  it("stops listening when the delay ends without a wake", async () => {
    const wake = wakeSource();
    reconnecting("ws://relay.test/relay", { delayMs: 300, wake });
    await dropFirstSocket();
    expect(wake.listeners.size).toBe(1);

    await vi.advanceTimersByTimeAsync(300);
    expect(sockets).toHaveLength(2);
    expect(wake.listeners.size).toBe(0);
  });

  it("stops listening when the transport is disposed", async () => {
    const wake = wakeSource();
    const transport = reconnecting("ws://relay.test/relay", { wake });
    await dropFirstSocket();
    expect(wake.listeners.size).toBe(1);

    await transport.dispose();
    expect(wake.listeners.size).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("wakes a socket URL provider that failed", async () => {
    const wake = wakeSource();
    const provider = vi.fn(async () => {
      if (provider.mock.calls.length === 1) throw new Error("node offline");
      return "ws://relay.test/relay";
    });
    reconnecting(provider, { wake });
    await vi.advanceTimersByTimeAsync(0);
    expect(provider).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(0);
    expect(wake.listeners.size).toBe(1);

    wake.wake(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
    expect(wake.listeners.size).toBe(0);
  });

  it("waits the whole delay without a wake handler", async () => {
    reconnecting("ws://relay.test/relay");
    await dropFirstSocket();

    await vi.advanceTimersByTimeAsync(59_999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
  });
});

describe("WsTransport reconnect backoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts the backoff over after a connection that stayed up", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const retryIndexes: number[] = [];
    const transport = new WsTransport("ws://node.test/ws", fakeSocketPlatform(sockets), {
      preserveSocketPath: true,
      recordConnectionState: false,
      persistentReconnect: true,
      // The fake socket never answers a keepalive; no ping timeout ends a connection early.
      keepaliveIntervalMs: 600_000,
      getReconnectDelayMs: (retryCount) => {
        retryIndexes.push(retryCount);
        return 1_000;
      },
    });
    transports.push(transport);
    await vi.advanceTimersByTimeAsync(0);

    /** Opens the newest socket, keeps it up for `upMs`, then drops it and waits out the delay. */
    const connectionThatLasts = async (upMs: number) => {
      const socket = sockets.at(-1)!;
      socket.open();
      await vi.advanceTimersByTimeAsync(upMs);
      socket.drop();
      await vi.advanceTimersByTimeAsync(1_000);
    };
    /** The newest socket never opens. */
    const failedAttempt = async () => {
      sockets.at(-1)!.drop();
      await vi.advanceTimersByTimeAsync(1_000);
    };

    await connectionThatLasts(60_000);
    await failedAttempt();
    await failedAttempt();
    // A connection that drops at once keeps backing off.
    await connectionThatLasts(1_000);
    expect(retryIndexes).toEqual([0, 1, 2, 3]);

    // One that stayed up past two keepalive rounds was healthy: the next wait is the first again.
    await connectionThatLasts(WS_RECONNECT_STABLE_AFTER_MS);
    await failedAttempt();
    expect(retryIndexes).toEqual([0, 1, 2, 3, 0, 1]);
  });

  it("gives a bounded connection its retries again after it reconnected", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const transport = new WsTransport("ws://node.test/ws", fakeSocketPlatform(sockets), {
      preserveSocketPath: true,
      recordConnectionState: false,
      reconnectMaxRetries: 2,
      keepaliveIntervalMs: 600_000,
      getReconnectDelayMs: () => 1_000,
    });
    transports.push(transport);
    await vi.advanceTimersByTimeAsync(0);
    // Three healthy connections, each dropped once: the schedule used to count all three drops
    // against its two retries and stop for good.
    for (let round = 0; round < 3; round++) {
      sockets.at(-1)!.open();
      await vi.advanceTimersByTimeAsync(WS_RECONNECT_STABLE_AFTER_MS);
      sockets.at(-1)!.drop();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(sockets).toHaveLength(4);
    expect(sockets.at(-1)!.readyState).toBe(0);
  });
});

describe("WsTransport subscriptions while the socket is down", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setRetryJitterForTests({ enabled: false });
  });

  afterEach(() => {
    setRetryJitterForTests(null);
    vi.useRealTimers();
  });

  it("backs off while every reconnect fails, and resubscribes as soon as a socket opens", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const transport = new WsTransport("ws://node.test/ws", fakeSocketPlatform(sockets), {
      preserveSocketPath: true,
      recordConnectionState: false,
      persistentReconnect: true,
      getReconnectDelayMs: () => 1_000,
    });
    transports.push(transport);
    let attempts = 0;
    transport.withClient(makeAgentControlClient).subscribe(
      (client) => {
        attempts += 1;
        return client[AGENT_CONTROL_WS_METHODS.subscribeProposals]({});
      },
      () => undefined,
      { tag: AGENT_CONTROL_WS_METHODS.subscribeProposals },
    );
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.open();
    await vi.advanceTimersByTimeAsync(0);
    const before = attempts;
    sockets[0]!.drop();
    // Every later socket fails to open: the node is down for ten seconds.
    for (let elapsed = 0; elapsed < 10_000; elapsed += 50) {
      for (const socket of sockets.slice(1)) if (socket.readyState === 0) socket.drop();
      await vi.advanceTimersByTimeAsync(50);
    }
    // A flat 250 ms wait made 40 attempts here; the doubling wait makes 6
    // (250 ms, 0.5 s, 1 s, 2 s, then 4 s apart).
    expect(attempts - before).toBeLessThanOrEqual(6);

    // The node is back: the subscription does not sit out its 4 s wait.
    const socketCount = sockets.length;
    for (let waited = 0; sockets.length === socketCount && waited < 2_000; waited += 50) {
      await vi.advanceTimersByTimeAsync(50);
    }
    const socket = sockets.at(-1)!;
    expect(socket.readyState).toBe(0);
    socket.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(proposalRequests(socket)).toHaveLength(1);
  });

  it("doubles the wait from the base delay up to its ceiling", () => {
    expect(disconnectedSubscriptionRetryDelayMs(250, 0)).toBe(250);
    expect(disconnectedSubscriptionRetryDelayMs(250, 3)).toBe(2_000);
    expect(disconnectedSubscriptionRetryDelayMs(250, 9)).toBe(
      DISCONNECTED_SUBSCRIPTION_MAX_DELAY_MS,
    );
  });
});

describe("WsTransport keepalive", () => {
  const pings = (socket: FakeWebSocket) =>
    socket.sent.filter((frame) => (JSON.parse(frame) as { _tag: string })._tag === "Ping");

  it.each([
    [undefined, 8_000],
    [10_000, 10_000],
  ] as const)("pings every %s ms (default 8 s)", async (keepaliveIntervalMs, expected) => {
    vi.useFakeTimers();
    try {
      const transport = new WsTransport("ws://relay.test/relay", fakeSocketPlatform(sockets), {
        preserveSocketPath: true,
        shouldReconnect: () => false,
        recordConnectionState: false,
        ...(keepaliveIntervalMs === undefined ? {} : { keepaliveIntervalMs }),
      });
      transports.push(transport);
      subscribeProposals(transport, () => undefined);
      for (let turn = 0; turn < 50 && sockets.length === 0; turn += 1) {
        await vi.advanceTimersByTimeAsync(0);
      }
      sockets[0]!.open();
      await vi.advanceTimersByTimeAsync(expected - 1);
      expect(pings(sockets[0]!)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(pings(sockets[0]!)).toHaveLength(1);
      sockets[0]!.reply({ _tag: "Pong" });
      await vi.advanceTimersByTimeAsync(expected);
      expect(pings(sockets[0]!)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("WsTransport heartbeat timeout", () => {
  // A socket whose pings go unanswered past twice the keepalive interval.
  async function timeOutHeartbeat(recordConnectionState: boolean) {
    const onHeartbeatTimeout = vi.fn();
    const transport = new WsTransport("ws://relay.test/relay", fakeSocketPlatform(sockets), {
      preserveSocketPath: true,
      shouldReconnect: () => false,
      recordConnectionState,
      onHeartbeatTimeout,
    });
    transports.push(transport);
    subscribeProposals(transport, () => undefined);
    for (let turn = 0; turn < 50 && sockets.length === 0; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    sockets[0]!.open();
    await vi.advanceTimersByTimeAsync(3 * 8_000);
    return onHeartbeatTimeout;
  }

  it("records the timeout on the socket that owns the connection status", async () => {
    vi.useFakeTimers();
    try {
      const onHeartbeatTimeout = await timeOutHeartbeat(true);
      expect(onHeartbeatTimeout).toHaveBeenCalled();
      expect(getWsConnectionStatus().lastError).toBe("WebSocket heartbeat timed out.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the app's connection status alone for a secondary channel", async () => {
    vi.useFakeTimers();
    try {
      const before = getWsConnectionStatus();
      const onHeartbeatTimeout = await timeOutHeartbeat(false);
      expect(onHeartbeatTimeout).toHaveBeenCalled();
      expect(getWsConnectionStatus()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });
});
