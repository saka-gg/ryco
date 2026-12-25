import type { ChangeRequestChecksOverall } from "@ryco/client-runtime/state/pull-request-review";
import { useEffect, useEffectEvent, useRef } from "react";

import { useOnScreen } from "../../platform/useAppActive";
import { pullRequestLiveChecksIntervalMs } from "@ryco/mobile-core/features/pullRequests/model/pullRequestCheckRingModel";

/**
 * Keeps an open pull request's checks current while its screen is on screen (focused, app in
 * front), so a running CI moves on its own. Once every check finished it stops reading
 * (`pullRequestLiveChecksIntervalMs`) and reads once each time the screen comes back instead.
 */
export function usePullRequestLiveChecks(input: {
  readonly overall: ChangeRequestChecksOverall;
  readonly runningChecks: number;
  readonly open: boolean;
  readonly refresh: () => Promise<unknown>;
  /** A foreground return must also revalidate the account and pending review. */
  readonly refreshOnResume: () => void;
}): void {
  const { open } = input;
  const intervalMs = pullRequestLiveChecksIntervalMs(input.overall, input.runningChecks);
  const onScreen = useOnScreen();
  const read = useEffectEvent(() => void input.refresh());
  useEffect(() => {
    if (!open || !onScreen || intervalMs === null) return;
    const timer = setInterval(() => read(), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, onScreen, open]);

  const leftScreen = useRef(false);
  const resume = useEffectEvent(() => input.refreshOnResume());
  useEffect(() => {
    if (!onScreen) {
      leftScreen.current = true;
      return;
    }
    if (!leftScreen.current) return;
    leftScreen.current = false;
    resume();
  }, [onScreen]);
}
