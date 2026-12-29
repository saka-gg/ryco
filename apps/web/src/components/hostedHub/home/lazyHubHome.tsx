import type { ComponentProps } from "react";

import { preloadableLazy, useLazyComponentReady } from "../../../lib/preloadableLazy";
import type * as HubHomeModule from "./HubHome";

/**
 * The Hub's home, in its own chunk: a boot onto a thread never needs it. It
 * renders synchronously once loaded, which the `/` route's loader sees to.
 */
const LazyHubHome = preloadableLazy<ComponentProps<typeof HubHomeModule.HubHome>>(() =>
  import("./HubHome").then((module) => module.HubHome),
);

/** Start (or join) loading the home. Never rejects; a failure surfaces from the render. */
export const preloadHubHome = LazyHubHome.preload;

export function HubHomeOnDemand(props: ComponentProps<typeof HubHomeModule.HubHome>) {
  return useLazyComponentReady(LazyHubHome, true) ? <LazyHubHome {...props} /> : null;
}
