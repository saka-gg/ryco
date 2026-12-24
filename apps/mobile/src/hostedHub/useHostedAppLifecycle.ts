import { startHostedAppLifecycle } from "@ryco/mobile-core/hostedHub/appLifecycle";
import { useEffect } from "react";

import "./state";

/** Runs the hosted lifecycle binding while mounted. Mount this ONCE, above the hosted surfaces. */
export function useHostedAppLifecycle(): void {
  useEffect(() => startHostedAppLifecycle(), []);
}
