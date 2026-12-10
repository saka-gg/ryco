import { AppState, type AppStateStatus } from "react-native";
import { useEffect, useState } from "react";

import { useScreenFocused } from "../navigation/useScreenFocused";

/** Whether the app is in front: a backgrounded app or a locked screen is not. */
export function useAppActive(): boolean {
  const [state, setState] = useState<AppStateStatus>(AppState.currentState);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", setState);
    return () => subscription.remove();
  }, []);
  return state === "active";
}

/**
 * Whether what this renders in is on screen: its screen focused (`useScreenFocused`) and the app
 * in front. Polls and clocks that only feed what the user sees run while this holds.
 */
export function useOnScreen(): boolean {
  const focused = useScreenFocused();
  const active = useAppActive();
  return focused && active;
}
