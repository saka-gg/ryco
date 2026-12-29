import { startLiveActivityPush } from "@ryco/mobile-core/features/widgets/model/liveActivityPush";

import { getPreferencesSnapshot, subscribePreferences } from "../state/preferencesStore";
import { rycoWidgetsNative } from "../widgets/rycoWidgetsNative";

const loadBackgroundAlerts = () =>
  import("../notifications/push/backgroundAlertsRuntime").then((module) =>
    module.getMobileBackgroundAlerts(),
  );

/** Live Activity push updates over this build's widgets module (`startLiveActivityPush`). */
export function startMobileLiveActivityPush(input: {
  readonly setAvailable: (available: boolean) => void;
}): () => void {
  const native = rycoWidgetsNative();
  if (native === null) return () => undefined;
  return startLiveActivityPush({
    ...input,
    native,
    preferences: { getPreferencesSnapshot, subscribePreferences },
    loadBackgroundAlerts,
  });
}
