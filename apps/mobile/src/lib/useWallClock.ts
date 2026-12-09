import { useEffect, useState } from "react";

import { useOnScreen } from "../platform/useAppActive";

/**
 * "Now", read again every `intervalMs` while the screen is on screen (`useOnScreen`): for labels
 * that move with the calendar or a schedule, not by the second. A covered screen or a
 * backgrounded app stops the timer; coming back reads now at once if an interval has passed.
 */
export function useWallClock(intervalMs: number): number {
  const onScreen = useOnScreen();
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!onScreen) return;
    setNowMs((shown) => {
      const current = Date.now();
      return current - shown >= intervalMs ? current : shown;
    });
    const timer = setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, onScreen]);
  return nowMs;
}
