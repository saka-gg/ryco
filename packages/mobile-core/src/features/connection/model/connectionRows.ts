import {
  DEFAULT_SAVED_ENVIRONMENT_RUNTIME_STATE,
  isSavedEnvironmentSwitchedOff,
  type SavedEnvironmentConnectionState,
  type SavedEnvironmentRecord,
  type SavedEnvironmentRuntimeState,
} from "@ryco/client-runtime/connection";
import {
  isSavedEnvironmentOutOfReach,
  type SavedEnvironmentFailureKind,
} from "@ryco/client-runtime/connection/connectFailure";
import {
  getWsConnectionUiState,
  type WsConnectionStatus,
  type WsConnectionUiState,
} from "@ryco/client-runtime/rpc";
import type { EnvironmentId } from "@ryco/contracts";

/**
 * UI state for one environment's slot with the device-level online signal
 * overlaid. A keyed slot's `online: false` is inert in getWsConnectionUiState
 * unless that socket also recorded a disconnect, so an environment that never
 * attempted a connection (or whose slot was cleared on dispose) would read
 * "connecting" in airplane mode. Device-level connectivity outranks per-socket
 * phase for everything except a live socket. The slot's own `online` is the
 * device-level flag: a slot is seeded from the global and
 * setBrowserOnlineStatus writes every slot. Reading it from the slot keeps this
 * a pure function of its argument, so a compiled caller that caches it on the
 * subscribed status still sees the device go offline.
 */
export function wsUiStateForEnvironment(status: WsConnectionStatus): WsConnectionUiState {
  const uiState = getWsConnectionUiState(status);
  if (uiState === "connected") return uiState;
  return status.online ? uiState : "offline";
}

/**
 * What a saved machine's row says about its connection: the per-environment
 * state with the socket's own state overlaid for the reconnecting and offline
 * states it lacks. Each app draws it in its own style.
 */
export const CONNECTION_DISPLAY_STATES = [
  "connected",
  "connecting",
  "reconnecting",
  "error",
  "offline",
  "disconnected",
  "switched-off",
] as const;
export type ConnectionDisplayState = (typeof CONNECTION_DISPLAY_STATES)[number];

export const CONNECTION_DISPLAY_LABELS: Readonly<Record<ConnectionDisplayState, string>> = {
  connected: "Connected",
  connecting: "Connecting",
  reconnecting: "Offline",
  error: "Connection failed",
  offline: "Offline",
  disconnected: "Disconnected",
  "switched-off": "Switched off",
};

/**
 * A machine out of reach (off, asleep, on another network) is offline, not a
 * failed connection: it reads "Offline" while it fails and while the backoff
 * tries it again (`failureKind` is kept until a connect lands), so a dead
 * machine does not flash between connecting and failed on every retry.
 */
export function connectionDisplayState(
  connectionState: SavedEnvironmentConnectionState,
  wsUiState: WsConnectionUiState,
  failureKind?: SavedEnvironmentFailureKind | null,
): ConnectionDisplayState {
  if (wsUiState === "offline") return "offline";
  if (
    (connectionState === "error" || connectionState === "connecting") &&
    isSavedEnvironmentOutOfReach(failureKind)
  ) {
    return "offline";
  }
  if (wsUiState === "reconnecting" && connectionState === "connected") return "reconnecting";
  return connectionState;
}

// Never carries a bearer token: rows hold label/url/state only.
export interface ConnectionRow {
  readonly record: SavedEnvironmentRecord;
  readonly runtime: SavedEnvironmentRuntimeState;
  readonly displayState: ConnectionDisplayState;
  readonly statusLabel: string;
  /**
   * One plain sentence about why the machine is not connected (out of reach,
   * turned the connection down), for its row; `null` when there is nothing to
   * say. Never the platform's error text.
   */
  readonly statusDetail: string | null;
  /** The user switched the node off: it stays listed, dimmed, and never connects. */
  readonly switchedOff: boolean;
}

/**
 * One saved environment's socket UI state from the subscribed statuses. A
 * caller lists every record's id, so a status is always there; without one the
 * environment reads as a socket that has not started.
 */
export function savedEnvironmentUiState(
  statuses: ReadonlyMap<EnvironmentId, WsConnectionStatus>,
  environmentId: EnvironmentId,
): WsConnectionUiState {
  const status = statuses.get(environmentId);
  return status ? wsUiStateForEnvironment(status) : "connecting";
}

/** The sentence a machine's row shows under its name while it is not connected. */
export function connectionRowStatusDetail(runtime: SavedEnvironmentRuntimeState): string | null {
  if (runtime.connectionState === "connected") return null;
  if (runtime.authState === "requires-auth") return runtime.lastError;
  // Only a failure the driver sorted carries a sentence written for people; a
  // socket's close reason stays out of the row.
  return runtime.lastErrorKind == null ? null : runtime.lastError;
}

/**
 * One row per saved environment, sorted by label, derived only from the
 * snapshots the caller subscribes to: the registry, the runtime store and each
 * environment's own socket status. Nothing here reads a store directly, so a
 * caller can cache the rows on these inputs and still show a node dropping,
 * reconnecting or needing re-pairing. Each row reads its OWN environment's
 * socket: saved environments multi-connect, and one node reconnecting must not
 * repaint every other node.
 */
export function deriveConnectionRows(input: {
  readonly records: Readonly<Record<EnvironmentId, SavedEnvironmentRecord>>;
  readonly runtimeById: Readonly<Record<EnvironmentId, SavedEnvironmentRuntimeState | undefined>>;
  readonly statuses: ReadonlyMap<EnvironmentId, WsConnectionStatus>;
}): ReadonlyArray<ConnectionRow> {
  return Object.values(input.records)
    .map((record): ConnectionRow => {
      if (isSavedEnvironmentSwitchedOff(record)) {
        // What it last reported no longer applies: it is not connected at all.
        return {
          record,
          runtime: DEFAULT_SAVED_ENVIRONMENT_RUNTIME_STATE,
          displayState: "switched-off",
          statusLabel: CONNECTION_DISPLAY_LABELS["switched-off"],
          statusDetail: null,
          switchedOff: true,
        };
      }
      const runtime =
        input.runtimeById[record.environmentId] ?? DEFAULT_SAVED_ENVIRONMENT_RUNTIME_STATE;
      const displayState = connectionDisplayState(
        runtime.connectionState,
        savedEnvironmentUiState(input.statuses, record.environmentId),
        runtime.lastErrorKind,
      );
      return {
        record,
        runtime,
        displayState,
        statusLabel:
          runtime.authState === "requires-auth"
            ? "Needs re-pair"
            : CONNECTION_DISPLAY_LABELS[displayState],
        statusDetail: connectionRowStatusDetail(runtime),
        switchedOff: false,
      };
    })
    .toSorted((left, right) =>
      left.record.label.localeCompare(right.record.label, undefined, { sensitivity: "base" }),
    );
}
