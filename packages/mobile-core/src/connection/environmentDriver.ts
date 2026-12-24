import type {
  AuthSessionState,
  EnvironmentId,
  OrchestrationEvent,
  ScopedThreadRef,
  ThreadId,
} from "@ryco/contracts";
import {
  checkSavedEnvironmentSession,
  createEnvironmentConnection,
  createEnvironmentConnectionSupervisor,
  createSavedSessionRenewal,
  isSavedEnvironmentAwaitingRepair,
  describeSavedEnvironmentFailure,
  isSavedEnvironmentCredentialRejection,
  SAVED_ENVIRONMENT_REQUIRES_AUTH_MESSAGE,
  SavedEnvironmentConnectionCancelledError,
  SavedEnvironmentCredentialError,
  savedEnvironmentRequiresAuthState,
  type createRemoteEnvironmentApi,
  type EnvironmentConnection,
  type EnvironmentConnectionSupervisor,
  type EnvironmentStateSink,
  type PushSequenceMonitor,
  type SavedEnvironmentRecord,
  type SavedEnvironmentRuntimeState,
} from "@ryco/client-runtime/connection";
import { createKnownEnvironment } from "@ryco/client-runtime/knownEnvironment";
import {
  createWorkspaceChangeQueue,
  type WorkspaceChangeQueueDependencies,
} from "@ryco/client-runtime/state/orchestration";
import {
  WS_URL_PROVIDER_TIMEOUT_MS,
  writeEnvironmentServerConfig,
  type WsProtocolLifecycleHandlers,
  type WsRpcClient,
  type WsRpcProtocolSocketUrlProvider,
  type WsTransport,
} from "@ryco/client-runtime/rpc";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { selectEnvironmentState, useStore } from "@ryco/client-runtime/state/threads";
import {
  hasUnsentThreadWork,
  holdsLiveThreadBody,
  isThreadNonIdle,
  selectThreadBodyUsage,
} from "@ryco/client-runtime/state/threads/threadBodyResidency";

import { usableSavedSessionHint, type SavedSessionHints } from "./savedSessionHints.ts";
import type { PhoneStateSinkDriverHooks } from "./environmentStateSink.ts";
import {
  createThreadDetailEventApplier,
  type ThreadDetailEventApplier,
  type ThreadDetailEventScheduling,
} from "./threadDetailEvents.ts";

// Bound wrappers for every injected timer/lifecycle seam (the slice-3b lesson:
// unbound globals throw "Illegal invocation").
const boundNow = (): number => Date.now();
const boundSetTimeout = (callback: () => void, delayMs: number): ReturnType<typeof setTimeout> =>
  globalThis.setTimeout(callback, delayMs);
const boundClearTimeout = (timeoutId: ReturnType<typeof setTimeout>): void =>
  globalThis.clearTimeout(timeoutId);

// The push-sequence monitor is diagnostics-only; the phone has no monitor UI.
const noopPushSequenceMonitor: PushSequenceMonitor = {
  recordEvent: () => undefined,
  recordSnapshot: () => undefined,
};

// A real trailing throttle for the checkpoint-diff cache invalidation (§6). On
// maybeExecute it schedules `onFire` after `waitMs`, coalescing bursts; cancel
// clears the pending timer. Bound wrapper, no import-time side effects.
function createTrailingThrottle(onFire: () => void, waitMs: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    maybeExecute: () => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        onFire();
      }, waitMs);
    },
    cancel: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

type EnvironmentConnectionCallbacks = Parameters<typeof createEnvironmentConnection>[0];

/** What a hosted primary connection hands back to the supervisor it runs under. */
export type PrimaryConnectionCallbacks = Pick<
  Required<EnvironmentConnectionCallbacks>,
  | "pushSequenceMonitor"
  | "resetShellProjection"
  | "readShellResumeSequence"
  | "skipShellEvent"
  | "applyShellEvent"
  | "applyTerminalEvent"
> &
  // The supervisor's own form: it reports when the snapshot is current and ready.
  Pick<EnvironmentConnectionSupervisor, "syncShellSnapshot">;

/** The catalog surface the driver needs (the saved-environment catalog). */
export interface PhoneCatalogLike {
  readonly registryStore: {
    readonly subscribe: (listener: () => void) => () => void;
    readonly getState: () => {
      readonly markConnected: (environmentId: EnvironmentId, connectedAt: string) => void;
    };
  };
  readonly runtimeStore: {
    readonly getState: () => {
      readonly byId: Readonly<Record<EnvironmentId, SavedEnvironmentRuntimeState | undefined>>;
      readonly ensure: (environmentId: EnvironmentId) => void;
      readonly patch: (
        environmentId: EnvironmentId,
        patch: Partial<SavedEnvironmentRuntimeState>,
      ) => void;
    };
  };
  readonly hasHydrated: () => boolean;
  readonly waitForHydration: () => Promise<void>;
  readonly list: () => ReadonlyArray<SavedEnvironmentRecord>;
  readonly get: (environmentId: EnvironmentId) => SavedEnvironmentRecord | null;
  readonly readBearerToken: (environmentId: EnvironmentId) => Promise<string | null>;
  readonly writeBearerToken: (environmentId: EnvironmentId, token: string) => Promise<boolean>;
}

export interface PhoneEnvironmentDriverDeps {
  readonly catalog: PhoneCatalogLike;
  readonly remoteApi: Pick<
    ReturnType<typeof createRemoteEnvironmentApi>,
    "fetchRemoteSessionState" | "resolveRemoteWebSocketConnectionUrl" | "rotateRemoteBearerSession"
  >;
  readonly subscribeResume: (listener: (reason: string) => void) => () => void;
  readonly subscribeNetworkChange: (listener: () => void) => () => void;
  /** The runtime transport bound to the app's socket and observability. */
  readonly createTransport: (
    url: WsRpcProtocolSocketUrlProvider,
    handlers: WsProtocolLifecycleHandlers,
  ) => WsTransport;
  /**
   * The RPC client over that transport. `resolveSocketUrl` mints a fresh socket
   * URL, for an app that opens further sockets to the node (device video).
   */
  readonly createRpcClient: (
    transport: WsTransport,
    sockets: { readonly resolveSocketUrl: () => Promise<string> },
  ) => WsRpcClient;
  /** Where the node's stream lands: the threads store plus the app's own stores. */
  readonly createStateSink: (hooks: PhoneStateSinkDriverHooks) => EnvironmentStateSink;
  /** A thread that arrived over a detail stream may be this phone's promoted draft. */
  readonly markPromotedDraftThread: (threadRef: ScopedThreadRef) => void;
  /** The app's caches of node-owned file and diff state. */
  readonly workspaceCaches: Pick<
    WorkspaceChangeQueueDependencies,
    "invalidateCheckout" | "invalidateCheckpointDiffs"
  >;
  readonly applyTerminalEvent: EnvironmentConnectionCallbacks["applyTerminalEvent"];
  /** Drafts and queued sends: a thread holding any keeps its loaded body. */
  readonly readUnsentThreadWork: () => Parameters<typeof hasUnsentThreadWork>[1];
  /** The hosted primary connection, for an app that has a Hub plane. */
  readonly createPrimaryConnection?: (
    callbacks: PrimaryConnectionCallbacks,
  ) => EnvironmentConnection | null;
  /**
   * The node's last session answer per environment. With it, a connect whose
   * session is not due for renewal skips the pre-socket session check and
   * re-asks in the background once connected. Without it, every connect checks
   * first.
   */
  readonly sessionHints?: SavedSessionHints;
  /**
   * Whether the hosted primary connection may be built yet. The direct plane
   * starts before the snapshot cache has hydrated (see `runtime/startupBarrier`),
   * while hosted work stays behind full hydration: a primary connect asked for
   * earlier is deferred and replayed by {@link PhoneEnvironmentDriver.releaseDeferredPrimaryConnection}.
   * Omitted, the primary is always admitted.
   */
  readonly admitPrimaryConnection?: () => boolean;
  /**
   * Overrides the real saved-environment connect (which opens a live socket) —
   * used only by headless tests to drive the supervisor without a real WebSocket.
   */
  readonly connectSavedEnvironment?: (
    record: SavedEnvironmentRecord,
    isCancelled: () => boolean,
  ) => Promise<EnvironmentConnection>;
  /** Test seam: the frame scheduling of the thread-detail event batches. */
  readonly threadDetailEventScheduling?: ThreadDetailEventScheduling;
}

/** Directly paired machines the phone connects at once; a phone rarely has more. */
export const PHONE_SAVED_ENVIRONMENT_CONNECT_CONCURRENCY = 6;

export interface PhoneEnvironmentDriver {
  readonly supervisor: EnvironmentConnectionSupervisor;
  readonly start: () => () => void;
  readonly connectSavedEnvironment: (
    record: SavedEnvironmentRecord,
    isCancelled?: () => boolean,
  ) => Promise<EnvironmentConnection>;
  /**
   * Drop the remembered session answer for an environment whose credential is
   * being replaced or forgotten, so no later connect starts from it.
   */
  readonly forgetSessionHint: (environmentId: EnvironmentId) => void;
  /** Replay a primary connect `admitPrimaryConnection` deferred; a no-op otherwise. */
  readonly releaseDeferredPrimaryConnection: () => void;
}

/**
 * The checkout a thread's files screen lists, as far as the thread itself says:
 * its worktree, else its project's checkout. Null when that is not certain (a
 * worktree known only by id), so the caller drops the whole node's file caches.
 */
function resolveThreadCheckoutCwd(environmentId: EnvironmentId, threadId: ThreadId): string | null {
  const environment = selectEnvironmentState(useStore.getState(), environmentId);
  const shell = environment.threadShellById[threadId];
  if (!shell) return null;
  if (shell.worktreePath) return shell.worktreePath;
  if (shell.worktreeId) return null;
  return environment.projectById[shell.projectId]?.cwd ?? null;
}

/**
 * Wires the shared `createEnvironmentConnectionSupervisor` factory (no forked
 * runtime logic) for a phone app. On a paired environment the supervisor opens
 * the live WsTransport with the ws-token, subscribes the shell stream (which
 * flows into `state/threads` via the sink), and reconnects on resume.
 *
 * Everything app-specific is a dependency: the Expo app binds its stores and
 * native modules in `apps/mobile/src/connection/environmentDriver.ts`, the
 * SwiftUI app's headless core in `../runtime.ts`.
 */
export function createPhoneEnvironmentDriver(
  deps: PhoneEnvironmentDriverDeps,
): PhoneEnvironmentDriver {
  const { catalog, remoteApi, sessionHints } = deps;

  // Assigned immediately below; the input closures only read it once the
  // supervisor is running, so the forward reference is safe.
  let supervisor: EnvironmentConnectionSupervisor;
  const getSupervisor = () => supervisor;

  // Coalesced provider-cache invalidation (§6): the sink marks it needed (and
  // pokes the supervisor throttle); the throttle flushes it. Every cache holding
  // node-owned state hangs off this one flush — the checkpoint diffs and the
  // workspace file listings/reads/searches — mirroring the web service
  // (apps/web/src/environments/runtime/service.ts).
  let needsProviderInvalidation = false;
  // Per changed checkout and per changed diff range (shared with web), not every
  // node's files and every open diff.
  const workspaceChanges = createWorkspaceChangeQueue({
    resolveThreadCwd: resolveThreadCheckoutCwd,
    ...deps.workspaceCaches,
  });
  const flushProviderInvalidation = () => {
    needsProviderInvalidation = false;
    workspaceChanges.flush();
  };

  // Give the sink the supervisor handle so live thread-upserted/removed events
  // drive draft promotion + detail-subscription eviction/dispose (§4), and wire
  // the checkpoint-diff cache invalidation (§6).
  const stateSink = deps.createStateSink({
    supervisor: getSupervisor,
    markProviderInvalidationNeeded: () => {
      needsProviderInvalidation = true;
      getSupervisor().requestProviderInvalidation();
    },
    flushProviderInvalidation,
  });
  // Recovered/pushed thread-detail events flow through the same batch-effects path
  // as the shell stream (§4), one batch per frame. The applier registers a
  // thread-store mutation barrier, so it is created on first use and disposed
  // (flushed and unregistered) when the driver stops; a restart creates another.
  let threadDetailEvents: ThreadDetailEventApplier | null = null;
  const getThreadDetailEvents = () =>
    (threadDetailEvents ??= createThreadDetailEventApplier({
      stateSink,
      getSupervisor,
      workspaceChanges,
      markPromotedDraftThread: deps.markPromotedDraftThread,
      ...deps.threadDetailEventScheduling,
    }));

  const patchRuntime = (
    environmentId: EnvironmentId,
    patch: Partial<SavedEnvironmentRuntimeState>,
  ) => catalog.runtimeStore.getState().patch(environmentId, patch);

  // A retry keeps the failure it is retrying: a machine that is out of reach
  // stays shown as offline while the backoff tries it again, rather than
  // flashing between connecting and failed on every attempt and every return
  // to the foreground. A connect that lands clears it.
  const setRuntimeConnecting = (environmentId: EnvironmentId) =>
    patchRuntime(environmentId, { connectionState: "connecting" });
  const setRuntimeConnected = (environmentId: EnvironmentId) => {
    const connectedAt = nowIso();
    patchRuntime(environmentId, {
      connectionState: "connected",
      authState: "authenticated",
      connectedAt,
      disconnectedAt: null,
      lastError: null,
      lastErrorAt: null,
      lastErrorKind: null,
    });
    catalog.registryStore.getState().markConnected(environmentId, connectedAt);
  };
  const setRuntimeDisconnected = (environmentId: EnvironmentId, reason: string | null) =>
    patchRuntime(environmentId, {
      connectionState: "disconnected",
      disconnectedAt: nowIso(),
      ...(reason && reason.trim().length > 0 ? { lastError: reason, lastErrorAt: nowIso() } : {}),
    });
  // Only the plain sentence of the failure's kind reaches the screen; the
  // platform's text (a URL, a native file name) goes to the log.
  const setRuntimeError = (environmentId: EnvironmentId, error: unknown) => {
    const failure = describeSavedEnvironmentFailure(error);
    if (failure.kind === "failed") {
      console.warn("Saved environment connect failed", {
        environmentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    patchRuntime(environmentId, {
      connectionState: "error",
      lastError: failure.message,
      lastErrorAt: nowIso(),
      lastErrorKind: failure.kind,
    });
  };
  const setRuntimeRequiresAuth = (environmentId: EnvironmentId) =>
    patchRuntime(environmentId, savedEnvironmentRequiresAuthState(nowIso()));

  // Direct pairings renew their bearer while in use (shared with web and
  // desktop). The renewal replaces the stored bearer, so every use reads it
  // from the store and never presents one remembered from earlier: that one may
  // be superseded, and the node revokes the pairing when it sees it again.
  const savedSessionRenewal = createSavedSessionRenewal({
    readBearerToken: (environmentId) => catalog.readBearerToken(environmentId),
    writeBearerToken: (environmentId, token) => catalog.writeBearerToken(environmentId, token),
    setTimeout: boundSetTimeout,
    clearTimeout: boundClearTimeout,
  });
  const renewalCalls = (record: SavedEnvironmentRecord) => ({
    fetchSessionState: (bearerToken: string) =>
      remoteApi.fetchRemoteSessionState({ httpBaseUrl: record.httpBaseUrl, bearerToken }),
    rotate: (bearerToken: string) =>
      remoteApi.rotateRemoteBearerSession({ httpBaseUrl: record.httpBaseUrl, bearerToken }),
  });

  function createSavedEnvironmentClient(
    environmentId: EnvironmentId,
    owner: {
      /**
       * Whether this client's attempt, or the connection it registered, still
       * owns the environment's state. A socket an attempt left behind once
       * cancelled or replaced keeps reporting until it stops, and must not
       * overwrite the state of the connection that replaced it.
       */
      readonly speaksForEnvironment: () => boolean;
      readonly onCredentialRejected: () => void;
    },
  ): WsRpcClient {
    catalog.runtimeStore.getState().ensure(environmentId);
    const resolveSocketUrl = async (signal?: AbortSignal) => {
      const record = catalog.get(environmentId);
      if (!record) throw new Error(`Saved environment ${environmentId} not found.`);
      // The bearer is re-read on every attempt, never carried over from the
      // pre-connect session check: a concurrent renewal may have superseded
      // it, and the node revokes the whole pairing when it is shown a
      // superseded bearer.
      return remoteApi.resolveRemoteWebSocketConnectionUrl({
        wsBaseUrl: record.wsBaseUrl,
        httpBaseUrl: record.httpBaseUrl,
        bearerToken: await savedSessionRenewal.readBearerToken(environmentId),
        ...(signal === undefined ? {} : { signal }),
      });
    };
    const transport = deps.createTransport((signal) => resolveSocketUrl(signal), {
      getConnectionLabel: () => catalog.get(environmentId)?.label ?? null,
      getEnvironmentId: () => environmentId,
      persistentReconnect: true,
      // A token request that never answers would otherwise hold this
      // attempt until a resume or online event; the deadline aborts it and
      // lets the reconnect schedule try again. Direct connections only —
      // the hosted relay owns its own attempt lifecycle.
      urlProviderTimeoutMs: WS_URL_PROVIDER_TIMEOUT_MS,
      // A rejected bearer is not an outage the backoff can wait out.
      isTerminalUrlError: isSavedEnvironmentCredentialRejection,
      onTerminalUrlError: owner.onCredentialRejected,
      onAttempt: () => {
        if (owner.speaksForEnvironment()) setRuntimeConnecting(environmentId);
      },
      onOpen: () => {
        if (owner.speaksForEnvironment()) setRuntimeConnected(environmentId);
      },
      onError: (message) => {
        if (owner.speaksForEnvironment()) setRuntimeError(environmentId, new Error(message));
      },
      onClose: (details, context) => {
        if (!context.intentional && owner.speaksForEnvironment()) {
          setRuntimeDisconnected(environmentId, details.reason);
        }
      },
    });
    return deps.createRpcClient(transport, { resolveSocketUrl: () => resolveSocketUrl() });
  }

  async function connectSavedEnvironment(
    record: SavedEnvironmentRecord,
    isCancelled: () => boolean = () => false,
  ): Promise<EnvironmentConnection> {
    let registered: EnvironmentConnection | null = null;
    // Only this environment's live attempt, or the connection it registered,
    // reports the environment's state. An attempt a disconnect or a new pairing
    // cancelled, and a connection something else has since replaced, say
    // nothing about the credential the environment holds now.
    const speaksForEnvironment = () => {
      if (isCancelled()) return false;
      const current = getSupervisor().read(record.environmentId);
      return registered !== null ? current === registered : current === null;
    };

    const [bearerToken, hint] = await Promise.all([
      catalog.readBearerToken(record.environmentId),
      sessionHints?.read(record.environmentId).catch(() => null) ?? null,
    ]);
    if (!bearerToken) {
      if (speaksForEnvironment()) {
        patchRuntime(record.environmentId, {
          authState: "requires-auth",
          connectionState: "disconnected",
          lastError: "This phone no longer has the pairing for this machine. Pair it again.",
          lastErrorAt: nowIso(),
        });
      }
      throw new SavedEnvironmentCredentialError(
        "Saved environment is missing its saved credential.",
      );
    }

    const rejectCredential = () => {
      sessionHints?.forget(record.environmentId);
      if (!speaksForEnvironment()) return;
      setRuntimeRequiresAuth(record.environmentId);
      // Its transport has stopped; the dead connection leaves the supervisor
      // so a reconnect starts over with a session check. Deferred out of the
      // transport callback that reported it.
      globalThis.setTimeout(() => {
        if (registered !== null && getSupervisor().read(record.environmentId) === registered) {
          void getSupervisor()
            .remove(record.environmentId)
            .catch(() => false);
        }
      }, 0);
    };

    // A session the node vouched for earlier, far from expiry and not due for
    // renewal, needs no question before the socket: the ws-token request
    // answers an expired or revoked bearer with a terminal 401, which ends in
    // `rejectCredential` just as a failed check would. The check is asked in
    // the background instead, once the socket is on its way.
    const hintedSession = usableSavedSessionHint(hint, boundNow());
    let session: AuthSessionState;
    if (hintedSession !== null) {
      session = hintedSession;
      if (speaksForEnvironment()) {
        patchRuntime(record.environmentId, { role: hintedSession.role ?? null });
      }
    } else {
      // Asked before any socket exists whenever renewal may be due: a renewed
      // bearer must replace the presented one before a socket is built on it.
      const sessionCheck = await checkSavedEnvironmentSession({
        fetchSessionState: () =>
          remoteApi.fetchRemoteSessionState({ httpBaseUrl: record.httpBaseUrl, bearerToken }),
      }).catch((error: unknown) => {
        if (speaksForEnvironment()) setRuntimeError(record.environmentId, error);
        throw error;
      });
      if (sessionCheck.status === "requires-auth") {
        sessionHints?.forget(record.environmentId);
        if (speaksForEnvironment()) setRuntimeRequiresAuth(record.environmentId);
        throw new SavedEnvironmentCredentialError(SAVED_ENVIRONMENT_REQUIRES_AUTH_MESSAGE);
      }
      session = sessionCheck.session;
      if (speaksForEnvironment()) {
        // The node accepts the credential again (after pairing again, say), so
        // background reconnects resume.
        patchRuntime(record.environmentId, {
          authState: "authenticated",
          role: session.role ?? null,
        });
      }
    }
    // A pairing in use renews its bearer before a socket is built on it.
    const renewal = await savedSessionRenewal.renew({
      environmentId: record.environmentId,
      session,
      bearerToken,
      ...renewalCalls(record),
    });
    // An attempt a new pairing cancelled answered for the credential it replaced;
    // remembering that answer would undo the pairing's `forgetSessionHint`.
    if (hintedSession === null && !isCancelled()) {
      sessionHints?.record(record.environmentId, renewal.session);
    }

    const client = createSavedEnvironmentClient(record.environmentId, {
      speaksForEnvironment,
      onCredentialRejected: rejectCredential,
    });
    const knownEnvironment = createKnownEnvironment({
      id: record.environmentId,
      label: record.label,
      source: "manual",
      target: { httpBaseUrl: record.httpBaseUrl, wsBaseUrl: record.wsBaseUrl },
    });
    // The pairing's renewal, kept while this connection is registered, stops
    // with it.
    let stopRenewal: () => void = () => undefined;
    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        ...knownEnvironment,
        environmentId: record.environmentId,
      },
      client,
      onConfigUpdated: (config) => {
        writeEnvironmentServerConfig(record.environmentId, config);
        patchRuntime(record.environmentId, {
          descriptor: config.environment,
          serverConfig: config,
        });
      },
      pushSequenceMonitor: noopPushSequenceMonitor,
      resetShellProjection: (environmentId) => getSupervisor().resetShellProjection(environmentId),
      // The shell resumes after a reconnect; so does the hosted primary below,
      // where a resume the node verified counts as the session's current list.
      readShellResumeSequence: (environmentId) =>
        getSupervisor().readShellProjectionSequence(environmentId),
      skipShellEvent: (sequence, environmentId) =>
        getSupervisor().skipShellEvent(sequence, environmentId),
      applyShellEvent: (event, environmentId) =>
        getSupervisor().applyShellEvent(event, environmentId),
      syncShellSnapshot: (snapshot, environmentId) =>
        getSupervisor().syncShellSnapshot(snapshot, environmentId),
      applyTerminalEvent: deps.applyTerminalEvent,
      onDispose: () => stopRenewal(),
    });

    try {
      if (isCancelled()) {
        await connection.dispose().catch(() => undefined);
        throw new SavedEnvironmentConnectionCancelledError(record.environmentId);
      }
      registered = getSupervisor().register(connection);
      const isCurrent = () => getSupervisor().read(record.environmentId) === registered;
      // An in-session renewal refreshes the hint, so the next cold connect
      // starts from the rotated session instead of asking before its socket.
      const rememberSession = (next: AuthSessionState) =>
        sessionHints?.record(record.environmentId, next);
      stopRenewal = savedSessionRenewal.keepRenewed({
        environmentId: record.environmentId,
        session: renewal.session,
        isCurrent,
        onSession: rememberSession,
        ...renewalCalls(record),
      });
      if (hintedSession !== null) {
        // The skipped check, asked now: it refreshes the role and the renewal
        // schedule from the node's current answer, and a rejection ends this
        // connection exactly as a rejected ws-token request would.
        void savedSessionRenewal
          .readBearerToken(record.environmentId)
          .then((currentBearer) =>
            checkSavedEnvironmentSession({
              fetchSessionState: () =>
                remoteApi.fetchRemoteSessionState({
                  httpBaseUrl: record.httpBaseUrl,
                  bearerToken: currentBearer,
                }),
            }),
          )
          .then((check) => {
            if (!isCurrent()) return;
            if (check.status === "requires-auth") {
              rejectCredential();
              return;
            }
            sessionHints?.record(record.environmentId, check.session);
            if (speaksForEnvironment()) {
              patchRuntime(record.environmentId, { role: check.session.role ?? null });
            }
            stopRenewal();
            stopRenewal = savedSessionRenewal.keepRenewed({
              environmentId: record.environmentId,
              session: check.session,
              isCurrent,
              onSession: rememberSession,
              ...renewalCalls(record),
            });
          })
          .catch(() => undefined);
      }
      return connection;
    } catch (error) {
      if (!(error instanceof SavedEnvironmentConnectionCancelledError)) {
        if (speaksForEnvironment()) setRuntimeError(record.environmentId, error);
        await connection.dispose().catch(() => undefined);
      }
      throw error;
    }
  }

  let primaryConnectionDeferred = false;
  supervisor = createEnvironmentConnectionSupervisor<SavedEnvironmentRecord>({
    isHostedMode: () => false,
    now: boundNow,
    setTimeout: boundSetTimeout,
    clearTimeout: boundClearTimeout,
    createInvalidationThrottle: () =>
      createTrailingThrottle(() => {
        if (needsProviderInvalidation) flushProviderInvalidation();
      }, 100),
    resetProviderInvalidation: () => {
      needsProviderInvalidation = false;
      workspaceChanges.reset();
    },
    // The direct plane has no primary environment, so this stays `null` for a
    // direct-only build — including at supervisor `start()`. It becomes non-null
    // only once the hosted runtime has written a primary descriptor for a
    // selected Hub node, and that connection runs through the Hub relay. The
    // relay connection is installed by the lazily loaded hosted runtime, so the
    // relay and E2EE code stays off the launch path.
    createPrimaryConnection: () => {
      if (deps.admitPrimaryConnection?.() === false) {
        primaryConnectionDeferred = true;
        return null;
      }
      if (deps.createPrimaryConnection === undefined) return null;
      return deps.createPrimaryConnection({
        pushSequenceMonitor: noopPushSequenceMonitor,
        resetShellProjection: (environmentId) =>
          getSupervisor().resetShellProjection(environmentId),
        readShellResumeSequence: (environmentId) =>
          getSupervisor().readShellProjectionSequence(environmentId),
        skipShellEvent: (sequence, environmentId) =>
          getSupervisor().skipShellEvent(sequence, environmentId),
        applyShellEvent: (event, environmentId) =>
          getSupervisor().applyShellEvent(event, environmentId),
        applyTerminalEvent: deps.applyTerminalEvent,
        syncShellSnapshot: (snapshot, environmentId, callbacks) =>
          getSupervisor().syncShellSnapshot(snapshot, environmentId, callbacks),
      });
    },
    listSavedEnvironmentRecords: () => catalog.list(),
    hasSavedEnvironmentRegistryHydrated: () => catalog.hasHydrated(),
    waitForSavedEnvironmentRegistryHydration: () => catalog.waitForHydration(),
    subscribeSavedEnvironmentRegistry: (listener) => catalog.registryStore.subscribe(listener),
    connectSavedEnvironment: (record, isCancelled) =>
      (deps.connectSavedEnvironment ?? connectSavedEnvironment)(record, isCancelled),
    isSavedEnvironmentAwaitingRepair: (environmentId) =>
      isSavedEnvironmentAwaitingRepair(catalog.runtimeStore.getState().byId[environmentId]),
    disconnectSavedEnvironment: async (environmentId) => {
      await getSupervisor().remove(environmentId);
    },
    waitForPrimaryShellSnapshotApplied: () => Promise.resolve(),
    // Every paired machine starts connecting at launch: one that is asleep or
    // out of reach must not hold a reachable one behind it.
    savedEnvironmentConnectConcurrency: PHONE_SAVED_ENVIRONMENT_CONNECT_CONCURRENCY,
    subscribeBrowserResume: (listener) => deps.subscribeResume(listener),
    subscribeNetworkChange: (listener) => deps.subscribeNetworkChange(listener),
    isThreadDetailSubscriptionNonIdle: (environmentId, threadId) =>
      isThreadNonIdle(useStore.getState(), scopeThreadRef(environmentId, threadId)),
    listThreadBodies: () => selectThreadBodyUsage(useStore.getState()),
    evictThreadBodies: (threadRefs) => useStore.getState().evictThreadBodies(threadRefs),
    // A thread reopened while its body is still held resumes after its last event.
    holdsThreadBody: (threadRef) => holdsLiveThreadBody(useStore.getState(), threadRef),
    isThreadBodyProtected: (threadRef) =>
      hasUnsentThreadWork(threadRef, deps.readUnsentThreadWork()),
    syncThreadDetailSnapshot: (environmentId, snapshot) =>
      useStore
        .getState()
        .syncServerThreadDetail((snapshot as { readonly thread: never }).thread, environmentId),
    // Windows and history pages carry bounded previews of large activity
    // payloads (tool output, diffs); a work row reads the full payload when it
    // opens (`orchestration.getActivityPayload`).
    threadWindowActivityPayloads: "preview",
    // A very long message arrives as its head; its row reads the whole text on
    // demand (`orchestration.getMessageText`).
    threadWindowMessageText: "preview",
    // Checkpoints arrive with their changed-file counts, not their file lists
    // (one turn can list thousands of files); Review reads a diff's files a
    // page at a time.
    threadWindowCheckpointFiles: "summary",
    // The first window of a thread fills a phone screen; the rest of the usual
    // window follows as history pages while the thread is shown.
    threadWindowInitialLimits: { messages: 30, proposedPlans: 30, activities: 60, checkpoints: 30 },
    // Covered stack screens keep their view retains (rows, anchor, queued sends): only the
    // focused screen (`focusThreadDetailView`) reads that rest, and leaving it stops what it
    // has not sent yet.
    threadViewFocusTracking: true,
    syncThreadWindowSnapshot: (environmentId, snapshot) =>
      useStore.getState().syncServerThreadWindow(snapshot, environmentId),
    syncThreadHistoryPage: (environmentId, threadId, page) =>
      useStore.getState().syncServerThreadHistoryPage(page, threadId, environmentId),
    setThreadHistoryRequestState: (input) =>
      useStore.getState().setServerThreadHistoryLoadState({
        ...input,
        loadState: {
          status: input.status,
          cursor: input.cursor,
          error: input.error,
        },
      }),
    applyThreadDetailEvent: (environmentId, event) =>
      getThreadDetailEvents().enqueue(environmentId, event as OrchestrationEvent),
    stateSink,
    onShellSnapshotReceived: () => undefined,
    onShellSnapshotCurrent: () => undefined,
    onShellSnapshotApplied: () => undefined,
    onShellSnapshotReady: () => undefined,
  });

  return {
    supervisor,
    start: () => {
      const stop = supervisor.start();
      return () => {
        // Buffered detail events belong to the connections being stopped.
        const applier = threadDetailEvents;
        threadDetailEvents = null;
        applier?.dispose();
        stop();
      };
    },
    connectSavedEnvironment,
    forgetSessionHint: (environmentId) => sessionHints?.forget(environmentId),
    releaseDeferredPrimaryConnection: () => {
      if (!primaryConnectionDeferred) return;
      primaryConnectionDeferred = false;
      supervisor.connectPrimary();
    },
  };
}
