import {
  canHideUntilClear,
  describeHostPressureWarning,
  dismissHostPressureWarning,
  EMPTY_HOST_PRESSURE_DISMISSALS,
  HostPressureDismissals,
  hostResourceMeters,
  pruneHostPressureDismissals,
  visibleHostPressureWarnings,
  type HostPressureDismissMode,
} from "@ryco/client-runtime/hostPressure";
import type { EnvironmentId } from "@ryco/contracts";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import { useEffect, useMemo } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useRelativeLabelTick } from "../../hooks/useRelativeTimeTick";
import { HOST_PRESSURE_POLL_MS, useHostResources } from "../../hostResources/hostResourcesQuery";
import { cn } from "../../lib/utils";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

/** Kept per device: one person's "hide" says nothing about another device's view. */
export const HOST_PRESSURE_DISMISSALS_STORAGE_KEY = "ryco:host-pressure-dismissals:v1";

/**
 * A small notice above the sidebar footer while the machine of the open thread (or this app's own
 * node) runs low on memory or disk. It reads the node every 30 s while the app is in the
 * foreground, and can be hidden until the problem clears or for an hour.
 */
export function SidebarHostPressureWarning(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const state = useHostResources(environmentId, HOST_PRESSURE_POLL_MS);
  const [dismissals, setDismissals] = useLocalStorage(
    HOST_PRESSURE_DISMISSALS_STORAGE_KEY,
    EMPTY_HOST_PRESSURE_DISMISSALS,
    HostPressureDismissals,
  );
  const resources = state.data;

  // Hides that can no longer hide anything (ended, or of an episode that cleared) are dropped.
  useEffect(() => {
    if (resources === null) return;
    const pruned = pruneHostPressureDismissals(dismissals, Date.now(), {
      environmentId,
      resources,
    });
    if (pruned !== dismissals) setDismissals(pruned);
  }, [dismissals, environmentId, resources, setDismissals]);

  // The clock moves with each sample and at least once a minute, so an hour's hide ends on time.
  const now = useRelativeLabelTick(
    useMemo(
      () => [
        resources?.sampledAt === undefined ? undefined : Date.parse(resources.sampledAt),
        ...dismissals.entries.map((entry) => entry.until),
      ],
      [dismissals, resources],
    ),
  );
  const warning = visibleHostPressureWarnings(resources, environmentId, dismissals, now)[0];
  if (!warning || resources === null) return null;

  const meter = hostResourceMeters(resources).find((candidate) => candidate.key === warning.kind);
  const severe = warning.level === "severe";
  const dismiss = (mode: HostPressureDismissMode) =>
    setDismissals((current) =>
      dismissHostPressureWarning(current, environmentId, warning, mode, Date.now()),
    );

  return (
    <div
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-md py-1 pr-1 pl-2 text-xs",
        severe ? "bg-destructive/12 text-destructive" : "bg-warning/12 text-warning",
      )}
    >
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      <span
        className="min-w-0 flex-1 truncate"
        title={meter ? `${meter.label}: ${meter.headline} (${meter.detail})` : undefined}
      >
        {describeHostPressureWarning(warning)}
      </span>
      <Menu>
        <MenuTrigger
          aria-label="Hide machine warning"
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-80 outline-hidden hover:bg-foreground/10 hover:opacity-100 focus-visible:ring-1 focus-visible:ring-ring"
        >
          <XIcon className="size-3" />
        </MenuTrigger>
        <MenuPopup align="end" side="top" className="min-w-40">
          {canHideUntilClear(warning) ? (
            <MenuItem onClick={() => dismiss("until-clear")} className="min-h-7 py-1 sm:text-xs">
              Hide until it clears
            </MenuItem>
          ) : null}
          <MenuItem onClick={() => dismiss("hour")} className="min-h-7 py-1 sm:text-xs">
            Hide for 1 hour
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
