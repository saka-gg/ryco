import type { ScopedThreadRef } from "@ryco/contracts";
import type { HubAppNode } from "@ryco/contracts/hub-apps";
import { Link } from "@tanstack/react-router";
import { InfoIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { hostedNodeRequiresNativeClient } from "../../../hostedHub/hostedConnectionCoordinator";
import type { HostedHubNode } from "../../../hostedHub/types";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { DeviceIcon } from "../../DeviceIcon";
import { InboxStatusGlyph } from "../../inboxSidebar/InboxStatusGlyph";
import { HubAppDeviceSwitch } from "../apps/HubAppDeviceStatus";
import {
  lastSeenLabel,
  nodeMetaLine,
  nodeSelectionBlocked,
  nodeSelectionBlockedReason,
  shortAge,
} from "../HostedNodeDisplay.logic";
import type { DeviceActivity } from "./hubHome.logic";

/**
 * One device on the home: what it is, whether it is there, and what runs on it.
 *
 * The whole card opens the device: its button is the name, stretched over the
 * card with `after:`, and the controls that lead elsewhere (details, a waiting
 * thread, Turn on) are siblings stacked above it. No control sits inside
 * another, and each has its own name and focus ring; the card's ring is inset
 * because the card clips its corners.
 */
export function HubHomeDeviceCard({
  node,
  appNode,
  activity,
  directoryStatus,
  browserStatus,
  nowMs,
  entranceIndex,
  open,
  onOpen,
  onOpenDetail,
}: {
  readonly node: HostedHubNode;
  /** The device's connected apps state, or `null` while apps are of no concern. */
  readonly appNode: HubAppNode | null;
  readonly activity: DeviceActivity;
  readonly directoryStatus: string;
  readonly browserStatus: string;
  readonly nowMs: number;
  /** Its place in the entrance, or `null` once that has played. */
  readonly entranceIndex: number | null;
  readonly open: boolean;
  readonly onOpen: () => void;
  readonly onOpenDetail: () => void;
}) {
  const nativeOnly = hostedNodeRequiresNativeClient(node);
  const blocked = { directoryStatus, browserStatus, node };
  const disabled = nodeSelectionBlocked(blocked);
  const revoked = node.revokedAt !== null;
  const online = !revoked && node.presence.online;

  return (
    <li
      className={cn(
        "hub-device-card app-surface relative flex min-w-0 flex-col overflow-hidden rounded-2xl border not-dark:bg-clip-padding",
        open ? "border-foreground/30" : "border-border/80",
        !disabled && "hub-device-card-live",
        entranceIndex !== null && "hub-enter",
      )}
      style={entranceIndex === null ? undefined : ({ "--i": entranceIndex } as CSSProperties)}
    >
      <div className="flex min-w-0 flex-1 flex-col p-4">
        <span
          aria-hidden
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground",
            !online && "text-muted-foreground",
          )}
        >
          <DeviceIcon
            environmentId={node.environmentId}
            label={node.label}
            platformOs={node.platformOs}
            className="size-4.5"
          />
        </span>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={open}
          title={nodeSelectionBlockedReason(blocked) ?? undefined}
          onClick={onOpen}
          className={cn(
            "mt-3.5 min-w-0 text-left outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
            !disabled && "cursor-pointer",
          )}
        >
          <span className={cn("block truncate font-medium", !online && "text-muted-foreground")}>
            {node.label}
          </span>
          <span className="mt-0.5 block truncate text-muted-foreground text-xs">
            {nodeMetaLine(node)}
          </span>
        </button>
        <div className="mt-4 flex min-h-6 min-w-0 items-center justify-between gap-3 text-xs">
          <DevicePresence node={node} online={online} />
          {nativeOnly && !revoked ? (
            <span className="truncate text-muted-foreground">Open in Desktop/Mobile</span>
          ) : online ? (
            <DeviceActivityLine activity={activity} />
          ) : revoked ? null : (
            <span className="truncate text-muted-foreground">
              {lastSeenLabel(node, nowMs, shortAge)}
            </span>
          )}
        </div>
      </div>
      {/* Never disabled — not for a revoked device, not while the directory is
          stale. Being unable to open it is exactly when the metadata is needed;
          disabling this would hide the explanation behind the symptom.

          The device is in the NAME, not in an `aria-describedby` description:
          with every card named "Device details", "click Device details" would be
          ambiguous on every home with more than one device, and voice control
          would have no way to say which. */}
      <button
        type="button"
        aria-label={`Device details: ${node.label}`}
        title="Details"
        onClick={onOpenDetail}
        className="absolute top-3 right-3 z-10 flex size-8 items-center justify-center rounded-lg text-muted-foreground/70 outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <InfoIcon aria-hidden className="size-4" />
      </button>
      {/* An offline device's apps are not known, and Offline is said above. */}
      {appNode && online ? (
        <div className="relative z-10 flex min-h-11 items-center border-border/60 border-t px-4 py-2">
          <HubAppDeviceSwitch node={appNode} className="w-full justify-between" />
        </div>
      ) : null}
    </li>
  );
}

/** Text and dot, never colour alone. The pulse says "live"; it stops with reduced motion. */
function DevicePresence({
  node,
  online,
}: {
  readonly node: HostedHubNode;
  readonly online: boolean;
}) {
  if (node.revokedAt !== null) {
    return <span className="shrink-0 text-destructive-foreground">Revoked</span>;
  }
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-2",
        online ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <span aria-hidden className="relative flex size-2 items-center justify-center">
        {online ? (
          <span className="hub-presence-pulse absolute inset-0 rounded-full bg-success" />
        ) : null}
        <span
          className={cn(
            "relative size-2 rounded-full",
            online ? "bg-success" : "border border-muted-foreground/60",
          )}
        />
      </span>
      {online ? "Online" : "Offline"}
    </span>
  );
}

/**
 * What runs there now. A thread that waits for the person is theirs to act on,
 * so it leads, in the attention colour, and opens; one that works says so.
 */
function DeviceActivityLine({ activity }: { readonly activity: DeviceActivity }) {
  const { working, waiting, workingThread, waitingThread } = activity;
  if (working === 0 && waiting === 0) {
    return <span className="truncate text-muted-foreground">Nothing running</span>;
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {waitingThread ? (
        <ActivityLink
          thread={waitingThread}
          kind="needs-input"
          className="bg-warning/10 text-warning-foreground hover:bg-warning/18"
        >
          {waiting} waiting for you
        </ActivityLink>
      ) : null}
      {workingThread ? (
        <ActivityLink
          thread={workingThread}
          kind="working"
          className="text-foreground hover:bg-accent"
        >
          {working} working
        </ActivityLink>
      ) : null}
    </span>
  );
}

function ActivityLink({
  thread,
  kind,
  className,
  children,
}: {
  readonly thread: ScopedThreadRef;
  readonly kind: "needs-input" | "working";
  readonly className: string;
  readonly children: ReactNode;
}) {
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(thread)}
      className={cn(
        "relative z-10 flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        className,
      )}
    >
      <InboxStatusGlyph kind={kind} className="size-3" />
      {children}
    </Link>
  );
}
