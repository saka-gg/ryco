import type { AppLifecycleService } from "@ryco/client-runtime/platform";

import { hubHost } from "./hubHost.ts";

/** The app's phase and network, asked for on each call so importing this listens to nothing. */
export const mobileAppLifecycle: AppLifecycleService = {
  isForeground: () => hubHost().appLifecycle().isForeground(),
  isOnline: () => hubHost().appLifecycle().isOnline(),
  subscribe: (listener) => hubHost().appLifecycle().subscribe(listener),
};
