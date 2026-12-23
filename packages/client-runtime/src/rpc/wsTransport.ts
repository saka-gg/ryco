import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";

import type { EnvironmentId } from "@ryco/contracts";
import type { ObservabilityService, SocketService } from "../platform/index.ts";
import { clearAllTrackedRpcRequests } from "./requestLatencyState.ts";
import { jitterRetryDelayMs } from "./retryJitter.ts";
import {
  createWsRpcProtocolLayer,
  hasErrorTag,
  isAwaitingAdmission,
  makeHostedRpcProtocolClient,
  makeDeviceRpcProtocolClient,
  resetWsProtocolReconnectBackoff,
  type DeviceRpcProtocolClient,
  type HostedRpcProtocolClient,
  type WsProtocolLifecycleHandlers,
  type WsRpcProtocolSocketUrlProvider,
} from "./protocol.ts";
import { isTransportConnectionErrorMessage } from "../errors/transportError.ts";

/**
 * Why a subscription stopped for good. Failure messages can carry user data, so
 * an `onError` hook never sees the failure itself, only this classification.
 */
export type SubscriptionFailureKind = "unsupported" | "response-too-large" | "failed";

export interface SubscribeOptions {
  readonly retryDelay?: Duration.Input;
  readonly onResubscribe?: () => void;
  /**
   * The subscription stopped for good: a failure no retry can fix, or a
   * listener that threw. Receives `classifyFailure`'s verdict for a stream
   * failure when one is given, and nothing otherwise.
   */
  readonly onError?: (kind?: SubscriptionFailureKind) => void;
  /** Classifies a stream failure for `onError` so callers can pick a fallback. */
  readonly classifyFailure?: (error: unknown) => SubscriptionFailureKind;
  readonly tag?: string;
}

export interface RequestOptions {
  /**
   * Abandons the request: before it is sent it never goes out; once running,
   * its client fiber is interrupted, which tells the server to interrupt the
   * handler. The promise rejects with an `AbortError`. Use
   * `AbortSignal.timeout(ms)` to bound a request.
   */
  readonly signal?: AbortSignal | undefined;
}

/** What an aborted request rejects with (the neutral runtime has no `signal.reason`). */
export class RpcRequestAbortedError extends Error {
  constructor() {
    super("The request was aborted.");
    this.name = "AbortError";
  }
}

const DEFAULT_SUBSCRIPTION_RETRY_DELAY_MS = Duration.millis(250);
/**
 * Ceiling for resubscribing after a retryable failure (the socket is down, the
 * thread does not exist yet). Each failure in a row doubles the wait from the
 * base delay, so a socket held down does not cost every subscription four
 * attempts a second; a socket that opens again wakes them at once.
 */
export const DISCONNECTED_SUBSCRIPTION_MAX_DELAY_MS = 4_000;
/**
 * Ceiling for re-checking a subscription its connection refused only for now
 * (`isAwaitingAdmission`). Nothing is sent while it waits, so the cost is a
 * local check; the cap bounds how late the stream starts after the connection
 * admits it.
 */
export const AWAITING_SESSION_SUBSCRIPTION_MAX_DELAY_MS = 4_000;
/**
 * Ceiling for resubscribing after the server failed a stream with a resync
 * request (a slow-consumer overflow of the terminal or an orchestration
 * stream). An overflow the server
 * reproduces on every bootstrap would otherwise loop at the base retry delay,
 * re-sending the whole bootstrap each time; consecutive resyncs back off
 * exponentially and a quiet period resets the backoff.
 */
export const RESYNC_SUBSCRIPTION_MAX_DELAY_MS = 8_000;
const RESYNC_SUBSCRIPTION_BACKOFF_RESET_MS = 30_000;
const RESYNC_ERROR_MESSAGE_FRAGMENT = "reconnect to resynchronize";
const NOOP: () => void = () => undefined;
export const THREAD_NOT_FOUND_ERROR_RE = /^Thread\s.+\swas not found$/u;
export const SUBSCRIPTION_STREAM_DONE_SCHEMA_ERROR_FRAGMENT = "SchemaError(Expected array";

interface TransportSession<Client> {
  readonly clientPromise: Promise<Client>;
  readonly clientScope: Scope.Closeable;
  readonly runtime: ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never>;
  /** Clients of other groups on this session's socket (`withClient`), by their factory. */
  readonly groupClients: Map<unknown, Promise<unknown>>;
}

/** A transport's requests and subscriptions through a client of another RPC group. */
export interface RpcTransportClientView<Client> {
  readonly request: <TSuccess>(
    execute: (client: Client) => Effect.Effect<TSuccess, Error, never>,
    options?: RequestOptions,
  ) => Promise<TSuccess>;
  readonly subscribe: <TValue>(
    connect: (client: Client) => Stream.Stream<TValue, Error, never>,
    listener: (value: TValue) => void,
    options?: SubscribeOptions,
  ) => () => void;
}

interface StreamRequestStartInfo {
  readonly id: string;
  readonly tag: string;
  readonly stream: boolean;
}

/** A request made on a transport that was already disposed: it was never sent. */
export class RpcTransportDisposedError extends Error {
  constructor() {
    super("Transport disposed");
    this.name = "RpcTransportDisposedError";
  }
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return String(error);
}

function isRetryableSubscriptionError(message: string): boolean {
  return (
    isTransportConnectionErrorMessage(message) || THREAD_NOT_FOUND_ERROR_RE.test(message.trim())
  );
}

/**
 * A server stream that overflowed for a slow consumer and asks for a resubscribe: the terminal
 * event stream's tagged error, or an orchestration stream's live-queue overflow, both of which
 * say "reconnect to resynchronize".
 */
function isResyncSubscriptionError(error: unknown, message: string): boolean {
  return (
    hasErrorTag(error, "TerminalSubscriptionResyncError") ||
    message.includes(RESYNC_ERROR_MESSAGE_FRAGMENT)
  );
}

/** Delay before the next resubscribe after `failures` retryable failures in a row. */
export function disconnectedSubscriptionRetryDelayMs(
  baseDelayMs: number,
  failures: number,
): number {
  return jitterRetryDelayMs(
    Math.min(
      Math.max(baseDelayMs, 1) * 2 ** Math.min(Math.max(failures, 0), 16),
      DISCONNECTED_SUBSCRIPTION_MAX_DELAY_MS,
    ),
    failures,
    "subscription-retry",
  );
}

/** Delay before the next resubscribe after `consecutiveResyncs` back-to-back resync failures. */
export function resyncSubscriptionRetryDelayMs(
  baseDelayMs: number,
  consecutiveResyncs: number,
): number {
  return Math.min(
    Math.max(baseDelayMs, 1) * 2 ** Math.min(Math.max(consecutiveResyncs, 0), 16),
    RESYNC_SUBSCRIPTION_MAX_DELAY_MS,
  );
}

export { isUnsupportedRpcError } from "../errors/transportError.ts";

/**
 * Effect's `Cause.squash` of a cause made only of interruptions: what a request
 * rejects with when its client is disposed or reconnected mid-request, or when
 * the node interrupts it on its way down. The wire test pins it.
 */
const INTERRUPTED_WITHOUT_ERROR = "All fibers interrupted without error";

/**
 * Whether the transport gave up on the request rather than the node answering
 * it: every socket failure reaches a pending request as an `RpcClientError`, a
 * disposal or reconnect interrupts it, and a disposed transport sends nothing.
 */
export function isRpcTransportFailure(error: unknown): boolean {
  return (
    hasErrorTag(error, "RpcClientError") ||
    error instanceof RpcTransportDisposedError ||
    (error instanceof Error && error.message === INTERRUPTED_WITHOUT_ERROR)
  );
}

/**
 * The node refused the call to this session (an `AuthRpcError`: a method above
 * its role). Read by tag, so callers need no contracts value import.
 */
export function isAuthRpcError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly _tag?: unknown })._tag === "AuthRpcError"
  );
}

/** The response did not fit the largest message the connection carries (relay cap). */
export function isResponseTooLargeError(error: unknown): boolean {
  return formatErrorMessage(error).includes(
    "The response exceeded the largest message this connection can carry",
  );
}

export function isSubscriptionStreamDoneError(message: string): boolean {
  return (
    message.includes(SUBSCRIPTION_STREAM_DONE_SCHEMA_ERROR_FRAGMENT) &&
    message.includes('"_tag":"Done"') &&
    message.includes("~effect/Cause/Done")
  );
}

const mainClientOf = <Client>(session: TransportSession<Client>): Promise<Client> =>
  session.clientPromise;

class RpcTransport<Client> {
  private readonly url: WsRpcProtocolSocketUrlProvider;
  private readonly socket: SocketService;
  private readonly observability: ObservabilityService;
  private readonly lifecycleHandlers: WsProtocolLifecycleHandlers | undefined;
  private disposed = false;
  private hasReportedTransportDisconnect = false;
  private intentionalCloseDepth = 0;
  private reconnectOperation: Promise<void> | null = null;
  private nextSessionId = 0;
  private activeSessionId = 0;
  private session: TransportSession<Client>;
  private lastHeartbeatPongAt = 0;
  private lastSocketOpenedAt = 0;
  private readonly makeClient: () => Effect.Effect<Client, never, RpcClient.Protocol | Scope.Scope>;
  private readonly subscriptionRetryWakeups = new Set<() => void>();
  /** Ends the pending retry wait of each subscription; a socket opened. */
  private readonly subscriptionSocketOpenWakeups = new Set<() => void>();
  private readonly streamRequestStartListeners = new Set<(info: StreamRequestStartInfo) => void>();

  constructor(
    url: WsRpcProtocolSocketUrlProvider,
    platform: { readonly observability: ObservabilityService; readonly socket: SocketService },
    makeClient: () => Effect.Effect<Client, never, RpcClient.Protocol | Scope.Scope>,
    lifecycleHandlers?: WsProtocolLifecycleHandlers,
  ) {
    this.url = url;
    this.socket = platform.socket;
    this.observability = platform.observability;
    this.makeClient = makeClient;
    this.lifecycleHandlers = lifecycleHandlers;
    this.session = this.createSession();
  }

  request<TSuccess>(
    execute: (client: Client) => Effect.Effect<TSuccess, Error, never>,
    options?: RequestOptions,
  ): Promise<TSuccess> {
    return this.requestWith(mainClientOf, execute, options);
  }

  /**
   * This socket's requests and subscriptions through a client of another RPC
   * group, for a group whose schemas load on demand rather than with the app's
   * own client. Each session builds that client the first time it is used and
   * closes it with the session; the protocol carries both clients' requests.
   */
  withClient<GroupClient>(
    makeClient: Effect.Effect<GroupClient, never, RpcClient.Protocol | Scope.Scope>,
  ): RpcTransportClientView<GroupClient> {
    const clientOf = (session: TransportSession<Client>): Promise<GroupClient> => {
      let client = session.groupClients.get(makeClient) as Promise<GroupClient> | undefined;
      if (client === undefined) {
        client = session.runtime.runPromise(Scope.provide(session.clientScope)(makeClient));
        session.groupClients.set(makeClient, client);
      }
      return client;
    };
    return {
      request: (execute, options) => this.requestWith(clientOf, execute, options),
      subscribe: (connect, listener, options) =>
        this.subscribeWith(clientOf, connect, listener, options),
    };
  }

  private async requestWith<RequestClient, TSuccess>(
    clientOf: (session: TransportSession<Client>) => Promise<RequestClient>,
    execute: (client: RequestClient) => Effect.Effect<TSuccess, Error, never>,
    options?: RequestOptions,
  ): Promise<TSuccess> {
    if (this.disposed) {
      throw new RpcTransportDisposedError();
    }

    const signal = options?.signal;
    if (signal?.aborted) throw new RpcRequestAbortedError();
    const session = this.session;
    const client = await clientOf(session);
    if (signal === undefined) {
      return await session.runtime.runPromise(Effect.suspend(() => execute(client)));
    }
    if (signal.aborted) throw new RpcRequestAbortedError();
    try {
      return await session.runtime.runPromise(
        Effect.suspend(() => execute(client)),
        { signal },
      );
    } catch (error) {
      // The interruption's own failure says less than why the caller aborted.
      if (signal.aborted) throw new RpcRequestAbortedError();
      throw error;
    }
  }

  async requestStream<TValue>(
    connect: (client: Client) => Stream.Stream<TValue, Error, never>,
    listener: (value: TValue) => void,
  ): Promise<void> {
    if (this.disposed) {
      throw new RpcTransportDisposedError();
    }

    const session = this.session;
    const client = await session.clientPromise;
    await session.runtime.runPromise(
      Stream.runForEachArray(connect(client), (values) =>
        Effect.sync(() => {
          for (const value of values) {
            try {
              listener(value);
            } catch {
              // Swallow listener errors so the stream can finish cleanly.
            }
          }
        }),
      ),
    );
  }

  subscribe<TValue>(
    connect: (client: Client) => Stream.Stream<TValue, Error, never>,
    listener: (value: TValue) => void,
    options?: SubscribeOptions,
  ): () => void {
    return this.subscribeWith(mainClientOf, connect, listener, options);
  }

  private subscribeWith<StreamClient, TValue>(
    clientOf: (session: TransportSession<Client>) => Promise<StreamClient>,
    connect: (client: StreamClient) => Stream.Stream<TValue, Error, never>,
    listener: (value: TValue) => void,
    options?: SubscribeOptions,
  ): () => void {
    if (this.disposed) {
      return () => undefined;
    }

    let active = true;
    let hasReceivedValue = false;
    let awaitingSessionRetries = 0;
    let disconnectedRetries = 0;
    let consecutiveResyncs = 0;
    let lastResyncAt = Number.NEGATIVE_INFINITY;
    let resyncReportedSession: TransportSession<Client> | null = null;
    const retryDelayMs = Duration.toMillis(
      Duration.fromInputUnsafe(options?.retryDelay ?? DEFAULT_SUBSCRIPTION_RETRY_DELAY_MS),
    );
    let cancelCurrentStream: () => void = NOOP;
    let admissionRevision = 0;
    let wakeRetry: () => void = NOOP;
    const admissionChanged = () => {
      admissionRevision += 1;
      wakeRetry();
    };
    const unsubscribeAdmission =
      this.lifecycleHandlers?.subscribeAdmissionChanges?.(admissionChanged) ?? NOOP;
    this.subscriptionRetryWakeups.add(admissionChanged);
    // Only a wait under way ends: an attempt already out is not retried again.
    const socketOpened = () => wakeRetry();
    this.subscriptionSocketOpenWakeups.add(socketOpened);
    const waitForRetry = (delayMs: number, observedRevision: number) => {
      // Register before the stream starts and compare revisions afterwards:
      // readiness can change between refusal and the rejection reaching us.
      if (!active || this.disposed || admissionRevision !== observedRevision) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          wakeRetry = NOOP;
          resolve();
        };
        const timer = setTimeout(finish, delayMs);
        wakeRetry = finish;
      });
    };

    void (async () => {
      for (;;) {
        if (!active || this.disposed) {
          return;
        }

        const session = this.session;
        const observedAdmissionRevision = admissionRevision;
        try {
          const runningStream = this.runStreamOnSession(
            session,
            clientOf,
            connect,
            listener,
            {
              ...(options?.tag === undefined ? {} : { tag: options.tag }),
              ...(options?.onError === undefined ? {} : { onError: options.onError }),
              ...(hasReceivedValue
                ? {
                    onStarted: () => {
                      try {
                        options?.onResubscribe?.();
                      } catch {
                        // Swallow reconnect hook errors so the stream can recover.
                      }
                    },
                  }
                : {}),
            },
            // The previous session can still drain callbacks while it closes.
            // It must not publish a baseline under the replacement's attempt.
            () => active && !this.disposed && session === this.session,
            () => {
              this.hasReportedTransportDisconnect = false;
              hasReceivedValue = true;
              awaitingSessionRetries = 0;
              disconnectedRetries = 0;
            },
          );
          cancelCurrentStream = runningStream.cancel;
          try {
            await runningStream.completed;
          } catch (error) {
            // Some node versions encode a clean stream end as a Done cause.
            // Reopen it below with the same backoff as a normal Exit.
            if (!isSubscriptionStreamDoneError(formatErrorMessage(error))) throw error;
          }
          cancelCurrentStream = NOOP;
          // The server ended the stream. Resubscribe after the retry backoff rather than at once: a
          // stream that ends right away would otherwise cost a request per round trip. A value on a
          // later attempt resets the backoff (markValueReceived).
          if (active && !this.disposed && session === this.session) {
            await waitForRetry(
              disconnectedSubscriptionRetryDelayMs(retryDelayMs, disconnectedRetries),
              observedAdmissionRevision,
            );
            disconnectedRetries += 1;
          }
        } catch (error) {
          cancelCurrentStream = NOOP;
          if (!active || this.disposed) {
            return;
          }

          if (session !== this.session) {
            continue;
          }

          if (isAwaitingAdmission(error)) {
            // Expected while a rebuilt hosted client's session synchronizes;
            // the stream starts once the connection admits it.
            await waitForRetry(
              Math.min(
                Math.max(retryDelayMs, 1) * 2 ** Math.min(awaitingSessionRetries, 16),
                AWAITING_SESSION_SUBSCRIPTION_MAX_DELAY_MS,
              ),
              observedAdmissionRevision,
            );
            awaitingSessionRetries += 1;
            continue;
          }

          const formattedError = formatErrorMessage(error);
          if (isResyncSubscriptionError(error, formattedError)) {
            // The stream delivered values before failing, so readiness alone cannot
            // reset this backoff; only a quiet period between resyncs does.
            const now = Date.now();
            consecutiveResyncs =
              now - lastResyncAt > RESYNC_SUBSCRIPTION_BACKOFF_RESET_MS
                ? 0
                : consecutiveResyncs + 1;
            lastResyncAt = now;
            if (resyncReportedSession !== session) {
              resyncReportedSession = session;
              console.warn("WebSocket RPC subscription resynchronizing", {
                ...(options?.tag === undefined ? {} : { tag: options.tag }),
                error: formattedError,
              });
            }
            await waitForRetry(
              resyncSubscriptionRetryDelayMs(retryDelayMs, consecutiveResyncs),
              observedAdmissionRevision,
            );
            continue;
          }
          if (!isRetryableSubscriptionError(formattedError)) {
            try {
              if (options?.classifyFailure) options.onError?.(options.classifyFailure(error));
              else options?.onError?.();
            } catch {
              // Swallow failure-hook errors so diagnostics cannot mask the subscription failure.
            }
            if (options?.onError) {
              console.warn("WebSocket RPC subscription failed");
            } else {
              console.warn("WebSocket RPC subscription failed", {
                error: formattedError,
              });
            }
            return;
          }

          if (!this.hasReportedTransportDisconnect) {
            console.warn("WebSocket RPC subscription disconnected", {
              error: formattedError,
            });
          }
          this.hasReportedTransportDisconnect = true;
          await waitForRetry(
            disconnectedSubscriptionRetryDelayMs(retryDelayMs, disconnectedRetries),
            observedAdmissionRevision,
          );
          disconnectedRetries += 1;
        }
      }
    })().finally(() => {
      unsubscribeAdmission();
      this.subscriptionRetryWakeups.delete(admissionChanged);
      this.subscriptionSocketOpenWakeups.delete(socketOpened);
    });

    return () => {
      active = false;
      wakeRetry();
      cancelCurrentStream();
    };
  }

  async reconnect() {
    if (this.disposed) {
      throw new RpcTransportDisposedError();
    }

    resetWsProtocolReconnectBackoff(this.lifecycleHandlers);
    if (this.reconnectOperation) return this.reconnectOperation;
    const reconnectOperation = Promise.resolve().then(async () => {
      if (this.disposed) {
        throw new RpcTransportDisposedError();
      }

      clearAllTrackedRpcRequests();
      this.lastHeartbeatPongAt = 0;
      const previousSession = this.session;
      this.session = this.createSession();
      for (const wake of this.subscriptionRetryWakeups) wake();
      await this.closeSession(previousSession);
    });

    this.reconnectOperation = reconnectOperation;
    try {
      await reconnectOperation;
    } finally {
      this.reconnectOperation = null;
    }
  }

  /** The environment this transport connects, when its owner told it. */
  environmentId(): EnvironmentId | null {
    return this.lifecycleHandlers?.getEnvironmentId?.() ?? null;
  }

  isHeartbeatFresh(maxAgeMs = 15_000): boolean {
    return this.lastHeartbeatPongAt > 0 && Date.now() - this.lastHeartbeatPongAt <= maxAgeMs;
  }

  /** Whether a socket of this transport opened at or after `sinceMs` (a reconnect since then). */
  hasReopenedSince(sinceMs: number): boolean {
    return this.lastSocketOpenedAt > 0 && this.lastSocketOpenedAt >= sinceMs;
  }

  async dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.lifecycleHandlers?.onDispose?.();
    for (const wake of this.subscriptionRetryWakeups) wake();
    await this.closeSession(this.session);
  }

  private closeSession(session: TransportSession<Client>) {
    this.intentionalCloseDepth += 1;
    return session.runtime.runPromise(Scope.close(session.clientScope, Exit.void)).finally(() => {
      this.intentionalCloseDepth -= 1;
      session.runtime.dispose();
    });
  }

  private createSession(): TransportSession<Client> {
    this.lifecycleHandlers?.onSessionStart?.();
    const sessionId = this.nextSessionId + 1;
    this.nextSessionId = sessionId;
    this.activeSessionId = sessionId;
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        createWsRpcProtocolLayer(this.url, this.socket, {
          ...this.lifecycleHandlers,
          isActive: () => !this.disposed && this.activeSessionId === sessionId,
          isCloseIntentional: () =>
            this.disposed ||
            this.intentionalCloseDepth > 0 ||
            this.lifecycleHandlers?.isCloseIntentional?.() === true,
          onHeartbeatPong: () => {
            this.lastHeartbeatPongAt = Date.now();
            this.lifecycleHandlers?.onHeartbeatPong?.();
          },
          onOpen: () => {
            this.lastSocketOpenedAt = Date.now();
            this.lifecycleHandlers?.onOpen?.();
            // Subscriptions waiting out a failure resubscribe on the new socket now.
            for (const wake of this.subscriptionSocketOpenWakeups) wake();
          },
          onRequestStart: (info) => {
            this.lifecycleHandlers?.onRequestStart?.(info);
            if (!info.stream) {
              return;
            }
            for (const listener of this.streamRequestStartListeners) {
              listener(info);
            }
          },
        }),
        this.observability.tracingLayer,
      ),
    );
    const clientScope = runtime.runSync(Scope.make());
    return {
      runtime,
      clientScope,
      clientPromise: runtime.runPromise(Scope.provide(clientScope)(this.makeClient())),
      groupClients: new Map(),
    };
  }

  private runStreamOnSession<StreamClient, TValue>(
    session: TransportSession<Client>,
    clientOf: (session: TransportSession<Client>) => Promise<StreamClient>,
    connect: (client: StreamClient) => Stream.Stream<TValue, Error, never>,
    listener: (value: TValue) => void,
    requestStart: {
      readonly tag?: string;
      readonly onStarted?: () => void;
      readonly onError?: (kind?: SubscriptionFailureKind) => void;
    },
    isActive: () => boolean,
    markValueReceived: () => void,
  ): {
    readonly cancel: () => void;
    readonly completed: Promise<void>;
  } {
    let resolveCompleted!: () => void;
    let rejectCompleted!: (error: unknown) => void;
    const completed = new Promise<void>((resolve, reject) => {
      resolveCompleted = resolve;
      rejectCompleted = reject;
    });
    let requestStartListener: ((info: StreamRequestStartInfo) => void) | null = null;
    if (requestStart.onStarted) {
      requestStartListener = (info) => {
        if (!isActive() || !info.stream) {
          return;
        }
        if (requestStart.tag !== undefined && info.tag !== requestStart.tag) {
          return;
        }
        requestStart.onStarted?.();
        if (requestStartListener) {
          this.streamRequestStartListeners.delete(requestStartListener);
          requestStartListener = null;
        }
      };
      this.streamRequestStartListeners.add(requestStartListener);
    }
    // One chunk from the server arrives as one array: deliver all of it in a
    // single synchronous pass, so whatever the listener batches (a store
    // commit per frame) sees the whole chunk, and only one effect runs per
    // chunk rather than per value.
    const deliver = (value: TValue) => {
      if (requestStart.tag) {
        this.observability.recordPerformance(`web.ws.stream.${requestStart.tag}`, value);
      }
      try {
        listener(value);
      } catch {
        try {
          requestStart.onError?.();
        } catch {
          // Swallow failure-hook errors so the stream stays live.
        }
        // Swallow listener errors so the stream stays live.
      }
    };
    const cancel = session.runtime.runCallback(
      Effect.promise(() => clientOf(session)).pipe(
        Effect.flatMap((client) =>
          Stream.runForEachArray(connect(client), (values) =>
            Effect.sync(() => {
              if (!isActive()) {
                return;
              }

              markValueReceived();
              for (const value of values) {
                if (!isActive()) return;
                deliver(value);
              }
            }),
          ),
        ),
      ),
      {
        onExit: (exit) => {
          if (requestStartListener) {
            this.streamRequestStartListeners.delete(requestStartListener);
            requestStartListener = null;
          }
          if (Exit.isSuccess(exit)) {
            resolveCompleted();
            return;
          }

          rejectCompleted(Cause.squash(exit.cause));
        },
      },
    );

    return {
      cancel,
      completed,
    };
  }
}

/**
 * The main application RPC transport. Its client also names the simulator
 * control RPCs: current servers serve them on this socket, and an older one
 * answers them with "Unknown request tag" without running anything, which
 * `createDirectDeviceRpcTransport` takes as its cue to use `/ws/device`.
 */
export class WsTransport extends RpcTransport<HostedRpcProtocolClient> {
  constructor(
    url: WsRpcProtocolSocketUrlProvider,
    platform: { readonly observability: ObservabilityService; readonly socket: SocketService },
    lifecycleHandlers?: WsProtocolLifecycleHandlers,
  ) {
    super(url, platform, () => makeHostedRpcProtocolClient, lifecycleHandlers);
  }
}

/**
 * Low-priority simulator control transport. It reuses the same lifecycle and
 * retry implementation while keeping its handler group and socket isolated.
 */
export class DeviceWsTransport extends RpcTransport<DeviceRpcProtocolClient> {
  constructor(
    url: WsRpcProtocolSocketUrlProvider,
    platform: { readonly observability: ObservabilityService; readonly socket: SocketService },
    lifecycleHandlers?: WsProtocolLifecycleHandlers,
  ) {
    super(url, platform, () => makeDeviceRpcProtocolClient, {
      ...lifecycleHandlers,
      preserveSocketPath: true,
      recordConnectionState: false,
    });
  }
}

/** The hosted relay's authoritative socket carries application and device control RPC together. */
export class HostedWsTransport extends RpcTransport<HostedRpcProtocolClient> {
  constructor(
    url: WsRpcProtocolSocketUrlProvider,
    platform: { readonly observability: ObservabilityService; readonly socket: SocketService },
    lifecycleHandlers?: WsProtocolLifecycleHandlers,
  ) {
    super(url, platform, () => makeHostedRpcProtocolClient, lifecycleHandlers);
  }
}
