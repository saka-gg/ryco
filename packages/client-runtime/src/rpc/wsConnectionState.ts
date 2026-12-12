import type { EnvironmentId } from "@ryco/contracts";
import * as Atom from "effect/reactivity/Atom";

import type { AppLifecycleService } from "../platform/index.ts";
import { appAtomRegistry } from "./atomRegistry.ts";
import { jitterRetryDelayMs } from "./retryJitter.ts";

export type WsConnectionUiState = "connected" | "connecting" | "error" | "offline" | "reconnecting";
export type WsReconnectPhase = "attempting" | "exhausted" | "idle" | "waiting";

export const WS_RECONNECT_INITIAL_DELAY_MS = 1_000;
export const WS_RECONNECT_BACKOFF_FACTOR = 2;
export const WS_RECONNECT_MAX_DELAY_MS = 64_000;
export const WS_RECONNECT_MAX_RETRIES = 7;
export const WS_RECONNECT_MAX_ATTEMPTS = WS_RECONNECT_MAX_RETRIES + 1;
/** Ceiling for a connection that never gives up — a saved remote environment. */
export const WS_PERSISTENT_RECONNECT_MAX_DELAY_MS = 60_000;
/**
 * A connection that stayed open this long before it closed was healthy: the
 * backoff starts over. Two keepalive rounds (`RPC_KEEPALIVE_INTERVAL`, 8 s), so
 * a server that accepts and then drops the socket still backs off.
 */
export const WS_RECONNECT_STABLE_AFTER_MS = 16_000;

/** The reconnect count of one socket's life, see {@link wsReconnectRetries}. */
export interface WsReconnectRetries {
  /** Retries since the last connection that stayed up. */
  readonly current: () => number;
  /** Counts a retry and answers its index (0 for the first since a stable connection). */
  readonly next: () => number;
  readonly opened: () => void;
  readonly closed: () => void;
}

/**
 * Counts reconnect retries since the last connection that stayed open for
 * {@link WS_RECONNECT_STABLE_AFTER_MS}. A socket that dropped after an hour
 * retries after a second again, not after the ceiling its earlier drops built.
 */
export function wsReconnectRetries(now: () => number = Date.now): WsReconnectRetries {
  let count = 0;
  let openedAt: number | null = null;
  return {
    current: () => count,
    next: () => count++,
    opened: () => {
      openedAt = now();
    },
    closed: () => {
      if (openedAt !== null && now() - openedAt >= WS_RECONNECT_STABLE_AFTER_MS) count = 0;
      openedAt = null;
    },
  };
}

export interface WsConnectionStatus {
  readonly attemptCount: number;
  readonly closeCode: number | null;
  readonly closeReason: string | null;
  readonly connectionLabel: string | null;
  readonly connectedAt: string | null;
  readonly disconnectedAt: string | null;
  readonly hasConnected: boolean;
  readonly lastError: string | null;
  readonly lastErrorAt: string | null;
  readonly nextRetryAt: string | null;
  readonly online: boolean;
  readonly phase: "idle" | "connecting" | "connected" | "disconnected";
  readonly reconnectAttemptCount: number;
  readonly reconnectMaxAttempts: number;
  readonly reconnectPhase: WsReconnectPhase;
  readonly socketUrl: string | null;
}

const INITIAL_WS_CONNECTION_STATUS = Object.freeze<WsConnectionStatus>({
  attemptCount: 0,
  closeCode: null,
  closeReason: null,
  connectionLabel: null,
  connectedAt: null,
  disconnectedAt: null,
  hasConnected: false,
  lastError: null,
  lastErrorAt: null,
  nextRetryAt: null,
  online: true,
  phase: "idle",
  reconnectAttemptCount: 0,
  reconnectMaxAttempts: WS_RECONNECT_MAX_ATTEMPTS,
  reconnectPhase: "idle",
  socketUrl: null,
});

export const wsConnectionStatusAtom = Atom.make(INITIAL_WS_CONNECTION_STATUS).pipe(
  Atom.keepAlive,
  Atom.withLabel("ws-connection-status"),
);

// Per-environment WS status, written alongside the global whenever a record call
// carries its owning EnvironmentId. The global atom stays the "most recent
// writer" view for single-connection consumers; anything deciding on behalf of a
// SPECIFIC environment (e.g. the mobile outbox drain gate) must read its slot
// here — with several environments connected the global races and the last
// writer wins.
const knownWsConnectionEnvironmentIds = new Set<EnvironmentId>();

export const wsConnectionStatusForEnvironmentAtom = Atom.family((environmentId: EnvironmentId) => {
  knownWsConnectionEnvironmentIds.add(environmentId);
  return Atom.make<WsConnectionStatus>({
    ...INITIAL_WS_CONNECTION_STATUS,
    // Device-level online state predates the slot; seed it from the global.
    online: getWsConnectionStatus().online,
  }).pipe(Atom.keepAlive, Atom.withLabel(`ws-connection-status:${environmentId}`));
});

// Keyed by the JSON list of environment ids, so equal lists share one atom.
const wsConnectionStatusesForEnvironmentsFamily = Atom.family((environmentIdsKey: string) => {
  const environmentIds = JSON.parse(environmentIdsKey) as ReadonlyArray<EnvironmentId>;
  return Atom.make(
    (get): ReadonlyMap<EnvironmentId, WsConnectionStatus> =>
      new Map(
        environmentIds.map((environmentId) => [
          environmentId,
          get(wsConnectionStatusForEnvironmentAtom(environmentId)),
        ]),
      ),
  ).pipe(Atom.withLabel(`ws-connection-statuses:${environmentIdsKey}`));
});

/**
 * The listed environments' own slots as one value, which changes whenever any
 * of them does. A view that derives one row per environment subscribes to
 * this instead of reading `getWsConnectionStatusForEnvironment` while it
 * renders: React Compiler caches such a read on the row inputs, so a node that
 * dropped would keep showing its old status.
 */
export function wsConnectionStatusesForEnvironmentsAtom(
  environmentIds: ReadonlyArray<EnvironmentId>,
): Atom.Atom<ReadonlyMap<EnvironmentId, WsConnectionStatus>> {
  return wsConnectionStatusesForEnvironmentsFamily(JSON.stringify(environmentIds));
}

/**
 * Bumped on every socket open, from any environment. The global phase can sit at
 * "connected" while a second environment's socket opens, so consumers that must
 * react to EVERY open (the mobile outbox drain) watch this instead of a global
 * phase edge.
 */
export const wsConnectionOpenedCountAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("ws-connection-opened-count"),
);

function isoNow() {
  return new Date().toISOString();
}

function updateWsConnectionStatus(
  updater: (current: WsConnectionStatus) => WsConnectionStatus,
): WsConnectionStatus {
  const nextStatus = updater(getWsConnectionStatus());
  appAtomRegistry.set(wsConnectionStatusAtom, nextStatus);
  return nextStatus;
}

function updateWsConnectionStatusForEnvironment(
  environmentId: EnvironmentId | null | undefined,
  updater: (current: WsConnectionStatus) => WsConnectionStatus,
): void {
  if (!environmentId) return;
  const atom = wsConnectionStatusForEnvironmentAtom(environmentId);
  appAtomRegistry.set(atom, updater(appAtomRegistry.get(atom)));
}

export interface WsConnectionMetadata {
  readonly connectionLabel?: string | null;
  /** When present, the record call also writes this environment's keyed slot. */
  readonly environmentId?: EnvironmentId | null;
  readonly versionMismatchHint?: string | null;
  /**
   * `false` records only the environment's keyed slot. A secondary environment
   * must not overwrite the global status, which the app reads as its primary
   * connection's — and reconnects the primary on.
   */
  readonly recordGlobal?: boolean;
  /** The socket retries forever with a capped backoff, so it is never `exhausted`. */
  readonly persistentReconnect?: boolean;
}

/** Applies one transition to the environment's slot and, unless opted out, the global status. */
function recordTransition(
  metadata: WsConnectionMetadata | undefined,
  transition: (current: WsConnectionStatus) => WsConnectionStatus,
): WsConnectionStatus {
  updateWsConnectionStatusForEnvironment(metadata?.environmentId, transition);
  if (metadata?.recordGlobal === false && metadata.environmentId) {
    return getWsConnectionStatusForEnvironment(metadata.environmentId);
  }
  return updateWsConnectionStatus(transition);
}

function normalizeConnectionLabel(label: string | null | undefined): string | null {
  const normalized = label?.trim();
  return normalized ? normalized : null;
}

export function getWsConnectionStatus(): WsConnectionStatus {
  return appAtomRegistry.get(wsConnectionStatusAtom);
}

export function getWsConnectionStatusForEnvironment(
  environmentId: EnvironmentId,
): WsConnectionStatus {
  return appAtomRegistry.get(wsConnectionStatusForEnvironmentAtom(environmentId));
}

/**
 * Forget an environment's keyed slot. Must run when its connection is disposed
 * for good (node switch, environment removal): the transport drops close events
 * for inactive sessions, so nothing else would ever move a disposed
 * environment's slot off "connected". The known-set guard keeps this a true
 * no-op for sockets that never recorded per-environment status, so disposal
 * allocates no unused status slots.
 */
export function clearWsConnectionStatusForEnvironment(environmentId: EnvironmentId): void {
  if (!knownWsConnectionEnvironmentIds.has(environmentId)) return;
  updateWsConnectionStatusForEnvironment(environmentId, (current) => ({
    ...INITIAL_WS_CONNECTION_STATUS,
    online: current.online,
  }));
}

export function getWsConnectionUiState(status: WsConnectionStatus): WsConnectionUiState {
  if (status.phase === "connected") {
    return "connected";
  }

  if (!status.online && (status.disconnectedAt !== null || status.phase === "disconnected")) {
    return "offline";
  }

  if (!status.hasConnected) {
    return status.phase === "disconnected" ? "error" : "connecting";
  }

  return "reconnecting";
}

export function recordWsConnectionAttempt(
  socketUrl: string,
  metadata?: WsConnectionMetadata,
): WsConnectionStatus {
  const connectionLabel = normalizeConnectionLabel(metadata?.connectionLabel);
  const transition = (current: WsConnectionStatus): WsConnectionStatus => ({
    ...current,
    attemptCount: current.attemptCount + 1,
    connectionLabel: connectionLabel ?? current.connectionLabel,
    nextRetryAt: null,
    phase: "connecting",
    reconnectAttemptCount: current.phase === "connected" ? 1 : current.reconnectAttemptCount + 1,
    reconnectPhase: "attempting",
    socketUrl,
  });
  return recordTransition(metadata, transition);
}

export function recordWsConnectionOpened(metadata?: WsConnectionMetadata): WsConnectionStatus {
  const connectionLabel = normalizeConnectionLabel(metadata?.connectionLabel);
  const transition = (current: WsConnectionStatus): WsConnectionStatus => ({
    ...current,
    closeCode: null,
    closeReason: null,
    connectionLabel: connectionLabel ?? current.connectionLabel,
    connectedAt: isoNow(),
    disconnectedAt: null,
    hasConnected: true,
    nextRetryAt: null,
    phase: "connected",
    reconnectAttemptCount: 0,
    reconnectPhase: "idle",
  });
  appAtomRegistry.set(
    wsConnectionOpenedCountAtom,
    appAtomRegistry.get(wsConnectionOpenedCountAtom) + 1,
  );
  return recordTransition(metadata, transition);
}

function appendHint(message: string | null | undefined, hint: string | null | undefined) {
  const normalizedMessage = message?.trim();
  const normalizedHint = hint?.trim();
  if (!normalizedMessage) {
    return normalizedHint ? `Hint: ${normalizedHint}` : null;
  }
  return normalizedHint ? `${normalizedMessage} Hint: ${normalizedHint}` : normalizedMessage;
}

export function recordWsConnectionErrored(
  message?: string | null,
  metadata?: WsConnectionMetadata,
): WsConnectionStatus {
  const transition = (current: WsConnectionStatus): WsConnectionStatus =>
    applyDisconnectState(
      current,
      {
        lastError:
          appendHint(message, metadata?.versionMismatchHint) ??
          appendHint(current.lastError, metadata?.versionMismatchHint),
        lastErrorAt: isoNow(),
      },
      metadata?.persistentReconnect === true ? { persistentReconnect: true } : undefined,
    );
  return recordTransition(metadata, transition);
}

export function recordWsConnectionClosed(
  details?: {
    readonly code?: number;
    readonly reason?: string;
  },
  metadata?: WsConnectionMetadata,
): WsConnectionStatus {
  const connectionLabel = normalizeConnectionLabel(metadata?.connectionLabel);
  const transition = (current: WsConnectionStatus): WsConnectionStatus =>
    applyDisconnectState(
      current,
      {
        closeCode: details?.code ?? current.closeCode,
        closeReason:
          appendHint(details?.reason, metadata?.versionMismatchHint) ??
          appendHint(current.closeReason, metadata?.versionMismatchHint),
      },
      {
        ...(connectionLabel === null ? {} : { connectionLabel }),
        ...(metadata?.persistentReconnect === true ? { persistentReconnect: true } : {}),
      },
    );
  return recordTransition(metadata, transition);
}

export function setBrowserOnlineStatus(online: boolean): WsConnectionStatus {
  // Device-level connectivity applies to every environment's slot alike.
  for (const environmentId of knownWsConnectionEnvironmentIds) {
    updateWsConnectionStatusForEnvironment(environmentId, (current) => ({ ...current, online }));
  }
  return updateWsConnectionStatus((current) => ({
    ...current,
    online,
  }));
}

/**
 * Clears the reconnect backoff of the environment's slot and, unless `recordGlobal` is false, the
 * global status.
 */
export function resetWsReconnectBackoff(metadata?: WsConnectionMetadata): WsConnectionStatus {
  return recordTransition(metadata, (current) => ({
    ...current,
    nextRetryAt: null,
    reconnectAttemptCount: 0,
    reconnectPhase: "idle",
  }));
}

export function resetWsConnectionStateForTests(): void {
  appAtomRegistry.set(wsConnectionStatusAtom, INITIAL_WS_CONNECTION_STATUS);
  appAtomRegistry.set(wsConnectionOpenedCountAtom, 0);
  for (const environmentId of knownWsConnectionEnvironmentIds) {
    appAtomRegistry.set(
      wsConnectionStatusForEnvironmentAtom(environmentId),
      INITIAL_WS_CONNECTION_STATUS,
    );
  }
}

export function seedWsConnectionOnlineStatus(
  appLifecycle: AppLifecycleService,
): WsConnectionStatus {
  return setBrowserOnlineStatus(appLifecycle.isOnline());
}

/**
 * Backoff for a connection that never gives up: the same doubling as the
 * bounded schedule, held at `WS_PERSISTENT_RECONNECT_MAX_DELAY_MS` instead of
 * ending. Spread per client (`jitterRetryDelayMs`), the ceiling included, so the
 * clients of a machine that restarts do not all come back at the same moment.
 */
export function getPersistentWsReconnectDelayMs(retryIndex: number): number {
  const index = Number.isInteger(retryIndex) && retryIndex > 0 ? retryIndex : 0;
  return jitterRetryDelayMs(
    Math.min(
      Math.round(
        WS_RECONNECT_INITIAL_DELAY_MS * WS_RECONNECT_BACKOFF_FACTOR ** Math.min(index, 16),
      ),
      WS_PERSISTENT_RECONNECT_MAX_DELAY_MS,
    ),
    index,
    "ws-reconnect",
  );
}

export function getWsReconnectDelayMsForRetry(retryIndex: number): number | null {
  if (!Number.isInteger(retryIndex) || retryIndex < 0 || retryIndex >= WS_RECONNECT_MAX_RETRIES) {
    return null;
  }

  return jitterRetryDelayMs(
    Math.min(
      Math.round(WS_RECONNECT_INITIAL_DELAY_MS * WS_RECONNECT_BACKOFF_FACTOR ** retryIndex),
      WS_RECONNECT_MAX_DELAY_MS,
    ),
    retryIndex,
    "ws-reconnect",
  );
}

function applyDisconnectState(
  current: WsConnectionStatus,
  updates: Partial<
    Pick<WsConnectionStatus, "closeCode" | "closeReason" | "lastError" | "lastErrorAt">
  >,
  metadata?: WsConnectionMetadata,
): WsConnectionStatus {
  const disconnectedAt = current.disconnectedAt ?? isoNow();
  const retryIndex = Math.max(0, current.reconnectAttemptCount - 1);
  const nextRetryDelayMs =
    current.nextRetryAt !== null || current.reconnectPhase === "exhausted"
      ? null
      : metadata?.persistentReconnect === true
        ? getPersistentWsReconnectDelayMs(retryIndex)
        : getWsReconnectDelayMsForRetry(retryIndex);

  return {
    ...current,
    ...updates,
    connectionLabel: normalizeConnectionLabel(metadata?.connectionLabel) ?? current.connectionLabel,
    disconnectedAt,
    nextRetryAt:
      nextRetryDelayMs === null
        ? current.nextRetryAt
        : new Date(Date.now() + nextRetryDelayMs).toISOString(),
    phase: "disconnected",
    reconnectPhase:
      current.reconnectPhase === "waiting" || current.reconnectPhase === "exhausted"
        ? current.reconnectPhase
        : nextRetryDelayMs === null
          ? "exhausted"
          : "waiting",
  };
}
