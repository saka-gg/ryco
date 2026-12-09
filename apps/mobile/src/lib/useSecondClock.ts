import { useSyncExternalStore } from "react";

import { useScreenFocused } from "../navigation/useScreenFocused";
import { secondClock } from "./secondClock";

const subscribeToNothing = () => () => undefined;
const readNoClock = () => 0;

/**
 * The second clock's instant for a label that counts up while `ticking`; 0 otherwise. A label on
 * a covered screen (one pushed over it, a background tab) stops ticking: it keeps the instant it
 * reads when it renders and ticks again once its screen is focused.
 */
export function useSecondClock(ticking: boolean): number {
  const focused = useScreenFocused();
  return useSyncExternalStore(
    ticking && focused ? secondClock.subscribe : subscribeToNothing,
    ticking ? secondClock.read : readNoClock,
  );
}
