import type { DesktopComputerJoinProblem } from "@ryco/contracts";
import { useEffect, useState } from "react";

/**
 * Why this computer stayed out of the account the desktop app is signed in to,
 * as main says it (`DesktopHostedIdentityState.computerProblem`); `null` when
 * it is in it, when nobody is signed in, or outside the desktop app.
 *
 * Read when the sign-in state changes and whenever `revision` does. The setter
 * takes what a sign-in just answered, so nothing is asked twice.
 */
export function useDesktopComputerJoinProblem(
  signedIn: boolean,
  revision?: unknown,
): readonly [
  DesktopComputerJoinProblem | null,
  (problem: DesktopComputerJoinProblem | null) => void,
] {
  const [problem, setProblem] = useState<DesktopComputerJoinProblem | null>(null);
  const read = window.desktopBridge?.getHostedIdentityState;
  useEffect(() => {
    if (!signedIn || !read) {
      setProblem(null);
      return;
    }
    let active = true;
    void read()
      .then((identity) => {
        if (active) setProblem(identity.computerProblem ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [signedIn, read, revision]);
  return [problem, setProblem];
}
