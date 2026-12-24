import type { SavedEnvironmentConnectionState } from "@ryco/client-runtime/connection";
import type { SavedEnvironmentFailureKind } from "@ryco/client-runtime/connection/connectFailure";
import type { WsConnectionUiState } from "@ryco/client-runtime/rpc";
import {
  CONNECTION_DISPLAY_LABELS,
  connectionDisplayState,
  type ConnectionDisplayState,
} from "@ryco/mobile-core/features/connection/model/connectionRows";

import type { StatusTone } from "../../components/StatusPill";

export type ConnectionToneState = ConnectionDisplayState;

/** This app's pill classes for a saved machine's shared display state. */
export function resolveConnectionTone(state: ConnectionToneState): StatusTone {
  const label = CONNECTION_DISPLAY_LABELS[state];
  switch (state) {
    case "connected":
      return {
        label,
        pillClassName: "bg-success-bg border border-success-border",
        textClassName: "text-success",
      };
    case "connecting":
      return {
        label,
        pillClassName: "bg-accent-bg border border-accent-border",
        textClassName: "text-accent-strong",
      };
    case "error":
      return {
        label,
        pillClassName: "bg-danger border border-danger-border",
        textClassName: "text-danger-foreground",
      };
    case "reconnecting":
    case "offline":
      return {
        label,
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
    case "disconnected":
      return {
        label,
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
    case "switched-off":
      return {
        label,
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
  }
}

export function connectionToneForEnvironment(
  connectionState: SavedEnvironmentConnectionState,
  wsUiState: WsConnectionUiState,
  failureKind?: SavedEnvironmentFailureKind | null,
): StatusTone {
  return resolveConnectionTone(connectionDisplayState(connectionState, wsUiState, failureKind));
}
