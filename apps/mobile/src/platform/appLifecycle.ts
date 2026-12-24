import type { AppLifecycleService } from "@ryco/client-runtime/platform";
import { createPhoneLifecycle } from "@ryco/mobile-core/platform/phoneLifecycle";
import * as Network from "expo-network";
import { AppState, type AppStateStatus } from "react-native";

// What the phases and network paths mean is `createPhoneLifecycle`'s; this only
// feeds it what React Native and Expo report.

/** A path type that tells two networks apart; `unknown` and `none` do not. */
function knownPathType(state: Network.NetworkState): Network.NetworkStateType | null {
  const type = state.type;
  if (
    type === undefined ||
    type === Network.NetworkStateType.UNKNOWN ||
    type === Network.NetworkStateType.NONE
  ) {
    return null;
  }
  return type;
}

function publishNetworkState(state: Network.NetworkState): void {
  // `undefined` (unknown) counts as online.
  lifecycle.reportNetwork({ online: state.isConnected !== false, path: knownPathType(state) });
}

function subscribeNative(): () => void {
  let disposed = false;
  let networkRevision = 0;

  const refreshNetworkState = () => {
    const revision = ++networkRevision;
    void Network.getNetworkStateAsync()
      .then((state) => {
        // OS notifications and later probes supersede this asynchronous result.
        if (!disposed && revision === networkRevision) publishNetworkState(state);
      })
      .catch(() => undefined);
  };

  const appStateSubscription = AppState.addEventListener("change", (next: AppStateStatus) => {
    if (disposed) return;
    // Connectivity changes can be missed while iOS suspends the app.
    if (next === "active" && !lifecycle.isForeground()) refreshNetworkState();
    lifecycle.reportPhase(next);
  });

  const networkSubscription = Network.addNetworkStateListener((state) => {
    if (disposed) return;
    ++networkRevision;
    publishNetworkState(state);
  });
  refreshNetworkState();

  return () => {
    disposed = true;
    appStateSubscription.remove();
    networkSubscription.remove();
  };
}

const isInBackground = () => AppState.currentState === "background";

const lifecycle = createPhoneLifecycle({
  startsInBackground: isInBackground,
  start: subscribeNative,
});

export const mobileAppLifecycle: AppLifecycleService = {
  // Asked of the system: true to the phase even before anything subscribed.
  isForeground: () => !isInBackground(),
  isOnline: lifecycle.isOnline,
  subscribe: lifecycle.subscribe,
};
