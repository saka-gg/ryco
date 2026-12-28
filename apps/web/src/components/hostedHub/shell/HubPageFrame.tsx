import type { ReactNode } from "react";

import { HubNavLinks, type HubDestination } from "./HubNav";
import { HubUserMenu } from "./HubUserMenu";
import { HubShell } from "./HubShell";

/**
 * Around every signed-in page of the Hub that the desktop app has too: the
 * website's bar here, the app's own window there (`./HubPageFrame.standard`,
 * wired by `src/clientModeSeams.ts`).
 */
export function HubPageFrame({
  current,
  children,
}: {
  readonly current: HubDestination | null;
  readonly children: ReactNode;
}) {
  return (
    <HubShell nav={<HubNavLinks current={current} />} trailing={<HubUserMenu />}>
      {children}
    </HubShell>
  );
}
