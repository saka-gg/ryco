import {
  hostedAccountRecoversOnConnectivity,
  hostedHubController,
  hostedHubStore,
} from "@ryco/client-runtime/authorization";
import { bindConnectivityRecovery } from "@ryco/client-runtime/connection";

import { getMobileHostedConnectionCoordinator } from "../connection/hostedConnectionCoordinator.ts";
import { connectionLog } from "../diagnostics/connectionLog.ts";
import { mobileAppLifecycle } from "../platform/appLifecycle.ts";
import { hubHost } from "../platform/hubHost.ts";
import { createMobileBackgroundStayPolicy } from "./backgroundStay.ts";
import { createRetainedWake } from "./retainedWake.ts";

/** Both ends of a step: one that never ends is what would hold every later one up. */
async function logged(step: string, run: () => Promise<void>): Promise<void> {
  connectionLog.note(step);
  try {
    await run();
    connectionLog.note(`${step}-done`);
  } catch (error) {
    connectionLog.note(`${step}-failed`);
    throw error;
  }
}

function bindRecovery(): () => void {
  const retainedWake = createRetainedWake({
    read: () => hostedHubStore.getState(),
    subscribe: (listener) => hostedHubStore.subscribe(listener),
    wake: () => getMobileHostedConnectionCoordinator().reconnectRetainedAfterForeground(),
  });
  const stop = bindConnectivityRecovery({
    lifecycle: mobileAppLifecycle,
    suspend: (reason) => {
      connectionLog.note("hub-suspend", { reason });
      hostedHubController.suspendBrowser(reason);
    },
    releaseBackground: () =>
      logged("hub-release", () =>
        getMobileHostedConnectionCoordinator().releaseNonRetainedForBackground(),
      ),
    recover: () => logged("hub-recover", () => hostedHubController.recoverAfterConnectivity()),
    beginWake: () => retainedWake.begin(),
    cancelWake: () => {
      retainedWake.cancel();
      getMobileHostedConnectionCoordinator().cancelPendingRecovery();
    },
    backgroundStay: createMobileBackgroundStayPolicy(hubHost().beginBackgroundStay()),
  });
  // Started again in a foreground that is already revalidated (Fast Refresh, a
  // new sign-in), the planner must be unpaused without waiting for another
  // native foreground event. The wake still waits for the authoritative access
  // check if it has not settled.
  if (mobileAppLifecycle.isForeground() && mobileAppLifecycle.isOnline()) {
    retainedWake.begin()();
  }
  return stop;
}

/**
 * Drives the hosted browser lifecycle from app foreground/background and
 * connectivity — the mobile analogue of the web hosted lifecycle, and the one
 * owner of hosted recovery on a phone.
 *
 * iOS tears down sockets once it suspends the app, so the runtime must be told
 * to suspend rather than discovering a dead socket later. A short app switch
 * keeps the connections: an iOS background task holds them open for a
 * background stay, and a return inside it only checks their heartbeats
 * (`bindConnectivityRecovery`, findings F1). Start this ONCE per app, whatever
 * is on screen — including the locked identity screen: an account whose
 * launch-time access check could not reach the Hub keeps its stored session,
 * and foreground/online is what re-runs that check. What a recovery runs is
 * the controller's decision, not this binding's.
 */
export function startHostedAppLifecycle(): () => void {
  let stopRecovery: (() => void) | null = null;
  let bound = false;
  const sync = () => {
    const recoverable = hostedAccountRecoversOnConnectivity(
      hostedHubStore.getState().accountStatus,
    );
    if (recoverable === bound) return;
    bound = recoverable;
    if (recoverable) {
      const stop = bindRecovery();
      // Binding may wake a connection, whose store update can end the account under it.
      if (bound) stopRecovery = stop;
      else stop();
    } else {
      stopRecovery?.();
      stopRecovery = null;
    }
  };
  const unsubscribe = hostedHubStore.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    stopRecovery?.();
    stopRecovery = null;
  };
}
