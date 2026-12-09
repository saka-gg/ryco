import { createSharedClock } from "@ryco/shared/sharedClock";

import { mobileAppLifecycle } from "../platform/appLifecycle";

/**
 * The phone's once-a-second clock for elapsed times; web's labels share the same clock. It stops
 * while the app is in the background and ticks at once when it comes back.
 */
export const secondClock = createSharedClock({
  intervalMs: 1000,
  visibility: {
    isVisible: () => mobileAppLifecycle.isForeground(),
    subscribe: (onChange) => mobileAppLifecycle.subscribe(() => onChange()),
  },
});
