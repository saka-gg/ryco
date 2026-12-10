import {
  PRIVATE_THREAD_TITLE,
  isThreadHiddenWhileSharing,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { useEffect } from "react";
import { AppState } from "react-native";

import { presentRecentThreadShortcuts } from "../features/shortcuts/appShortcutsRuntime";
import { rycoScreenCaptureNative } from "../platform/appRuntimeNative";
import { setScreenCaptured, useSharingPrivacy } from "./sharingMode";
import { selectSidebarThreadSummaryByRef, useStore } from "./threadsRuntime";

/**
 * Follows the OS capture flag: its change event, and a fresh read whenever the app comes to the
 * front (a recording started from Control Center while Ryco was in the background). Returns the
 * stop function; does nothing where the platform reports no capture.
 */
function startScreenCaptureWatch(): () => void {
  const native = rycoScreenCaptureNative();
  if (!native) return () => undefined;
  let stopped = false;
  const read = () => {
    void native
      .isScreenCaptured()
      .then((captured) => {
        if (!stopped) setScreenCaptured(captured);
      })
      .catch(() => undefined);
  };
  const subscription = native.addListener("onScreenCaptureChanged", (event) => {
    if (!stopped) setScreenCaptured(event.captured);
  });
  const appState = AppState.addEventListener("change", (next) => {
    if (next === "active") read();
  });
  read();
  return () => {
    stopped = true;
    subscription.remove();
    appState.remove();
  };
}

/**
 * Mounted with the unlocked app: follows the OS capture flag while the app runs, and names the
 * app icon's recent threads as sharing mode allows whenever it changes.
 */
export function SharingModeBridge(): null {
  useEffect(() => startScreenCaptureWatch(), []);
  const privacy = useSharingPrivacy();
  useEffect(() => {
    presentRecentThreadShortcuts((recent) => {
      if (!privacy.active) return recent;
      const ref = {
        environmentId: EnvironmentId.make(recent.environmentId),
        threadId: ThreadId.make(recent.threadId),
      };
      const summary = selectSidebarThreadSummaryByRef(useStore.getState(), ref);
      return summary !== undefined && isThreadHiddenWhileSharing(summary, privacy)
        ? { ...recent, title: PRIVATE_THREAD_TITLE }
        : recent;
    });
  }, [privacy]);
  return null;
}
