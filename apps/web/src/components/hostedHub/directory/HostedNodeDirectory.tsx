import {
  ChevronRightIcon,
  Loader2Icon,
  LogOutIcon,
  RefreshCwIcon,
  ServerIcon,
  UserRoundIcon,
} from "lucide-react";
import { useEffect, useRef } from "react";

import { useAccountIdentity } from "../../../hostedHub/accountProfile";
import { hostedNodeRequiresNativeClient } from "../../../hostedHub/hostedConnectionCoordinator";
import { navigateHub } from "../../../hostedHub/hubRoutes";
import { hostedHubController, useHostedHubStore } from "../../../hostedHub/state";
import type { HostedHubNode } from "../../../hostedHub/types";
import { useRelativeTimeTick } from "../../../hooks/useRelativeTimeTick";
import { DeviceIcon } from "../../DeviceIcon";
import { PHONE_ANCHORED_ACTIONS_CLASS_NAME } from "../../mobile/phoneAnchoredActions";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { NodePresence } from "../HostedConnectionControls";
import {
  directoryCountLine,
  lastSeenLabel,
  nodeMetaLine,
  nodeSelectionBlocked,
  sortNodes,
} from "../HostedNodeDisplay.logic";
import { HostedPwaControls } from "../HostedPwaControls";
import { HostedRelayTrustNotice } from "../HostedRelayTrustNotice";
import { HubPage } from "../shell/HubPage";
import { HubShell } from "../shell/HubShell";
import {
  HostedDirectoryDetail,
  HostedDirectoryEmptyState,
  HostedDirectoryNotices,
} from "./HostedDirectoryParts";
import { useHostedDirectory } from "./useHostedDirectory";

function NodeRow({
  node,
  nowMs,
  disabled,
  onConnect,
  onOpenDetail,
}: {
  readonly node: HostedHubNode;
  /**
   * One ticking snapshot for the whole list rather than a timer per row: at
   * twenty nodes the per-row hook was twenty intervals for a label that only
   * changes once a minute.
   */
  readonly nowMs: number;
  readonly disabled: boolean;
  readonly onConnect: () => void;
  readonly onOpenDetail: () => void;
}) {
  const lastSeen = lastSeenLabel(node, nowMs);
  const nativeOnly = hostedNodeRequiresNativeClient(node);

  return (
    // Two sibling controls with a full-height divider — never a button inside a
    // button, never an `absolute inset-0` overlay.
    //
    // `overflow-hidden` is what keeps the divider and the hover fill inside the
    // radius, and it is also a clip on both children: an OUTSET ring is drawn
    // outside the border box, so on a control that fills its parent's padding
    // box three of its four sides land in the clipped region. Every focus
    // indicator inside this row is therefore inset — the same rule the phone
    // home's identical two-control rows follow.
    <li className="flex items-stretch overflow-hidden rounded-xl border border-border bg-background">
      <button
        type="button"
        disabled={disabled || nativeOnly}
        onClick={onConnect}
        className="flex min-h-16 min-w-0 flex-1 flex-wrap items-center gap-3 px-4 py-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-60 disabled:hover:bg-transparent phone:min-h-18"
      >
        <span className="flex size-[36px] shrink-0 items-center justify-center rounded-lg bg-muted">
          <DeviceIcon
            environmentId={node.environmentId}
            label={node.label}
            platformOs={node.platformOs}
            className="size-4"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{node.label}</span>
          <span className="block truncate text-xs text-muted-foreground">{nodeMetaLine(node)}</span>
          {nativeOnly ? (
            <span className="block truncate text-xs font-medium text-muted-foreground">
              Open in Desktop/Mobile
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5">
          {/* Revocation is stated exactly once, here, by the unmodified
              presence component; the reason is folded into the meta line. */}
          <NodePresence node={node} />
          {lastSeen ? (
            <span className="whitespace-nowrap text-[11px] text-muted-foreground max-sm:hidden phone:hidden">
              {lastSeen}
            </span>
          ) : null}
        </span>
      </button>
      <span aria-hidden className="w-px shrink-0 bg-border/60" />
      {/* Never disabled — not for a revoked node, not while the directory is
          stale. Being unable to connect is exactly when the metadata is needed;
          disabling this would hide the explanation behind the symptom.

          Node identity is in the NAME, not in an `aria-describedby`
          description. A description is supplementary and is not what a
          name-based interface addresses: with every row named "Device details",
          "click Device details" was ambiguous on every directory with more than
          one device, and voice control had no way to say which. The action leads
          so a reader still hears what the control does first, and putting the
          label after a prefix — rather than "Studio details" — keeps the row's
          connect control the only accessible name that *starts* with the node's
          own label. */}
      <button
        type="button"
        aria-label={`Device details: ${node.label}`}
        onClick={onOpenDetail}
        className="flex w-[44px] shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ChevronRightIcon aria-hidden className="size-4" />
      </button>
    </li>
  );
}

/**
 * The phone tier's device list, at `/nodes`, for an account without devices, and
 * for a link that names no device this account can open.
 *
 * Every other tier shows devices on the Hub's home (`home/HubHome.tsx`). The web
 * phone tier is frozen, so its page keeps its composition: a list, and one
 * anchored group of actions.
 */
export function HostedNodeDirectory() {
  const directory = useHostedDirectory();
  const { nodes, status, browserStatus, isOwner, empty } = directory;
  const account = useHostedHubStore((state) => state.account);
  const identity = useAccountIdentity();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const nowMs = useRelativeTimeTick(60_000);
  // Enrollment is a page, not a flag: `/nodes/enroll` survives a refresh and
  // Back steps out of the wizard instead of leaving the Hub.
  const enroll = () => navigateHub({ kind: "nodes-enroll" });

  useEffect(() => {
    // Returning from a node used to land focus at the document root. The
    // heading, not the list: moving initial focus into the rows drops a screen
    // reader user past the surface's own title.
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <HubShell>
      <HubPage
        titleRef={headingRef}
        title={nodes.length === 1 ? "Your node" : "Your nodes"}
        description={
          <>
            <p className="truncate">
              {`Signed in as ${identity.handle}${
                account ? ` · ${account.role.charAt(0).toUpperCase()}${account.role.slice(1)}` : ""
              }`}
            </p>
            {nodes.length > 1 ? (
              <p className="mt-0.5 truncate text-xs">{directoryCountLine(nodes)}</p>
            ) : null}
          </>
        }
      >
        <HostedDirectoryNotices directory={directory} />
        {empty ? (
          <HostedDirectoryEmptyState isOwner={isOwner} onEnroll={enroll} />
        ) : (
          <>
            <ul role="list" className="mt-5 space-y-2" aria-busy={status === "loading"}>
              {sortNodes(nodes).map((node) => (
                <NodeRow
                  key={`${node.id}:${node.environmentId}`}
                  node={node}
                  nowMs={nowMs}
                  disabled={nodeSelectionBlocked({ directoryStatus: status, browserStatus, node })}
                  onConnect={() => void directory.select(node)}
                  onOpenDetail={() => directory.openDetail(node.id)}
                />
              ))}
              {status === "loading" && nodes.length === 0 ? (
                <>
                  {/* Skeletons only when there is nothing to keep: a refresh over
                    a live list keeps the rows and reports itself on the control
                    that was pressed. Skeletons carry no operable element. */}
                  {[0, 1, 2].map((index) => (
                    <li key={index}>
                      <Skeleton className="h-16 w-full rounded-xl" />
                    </li>
                  ))}
                </>
              ) : null}
            </ul>
            {status === "loading" && nodes.length === 0 ? (
              <p role="status" aria-live="polite" className="sr-only">
                Loading authorized nodes…
              </p>
            ) : null}
            {nodes.length > 0 ? (
              // The honest counterweight to a green pill that can be 20 seconds
              // stale — longer while the tab is backgrounded.
              <p className="mt-2 px-1 text-[11px] text-muted-foreground">
                Presence refreshes about every 20 seconds.
              </p>
            ) : null}
          </>
        )}
        <div className="mt-5">
          <HostedRelayTrustNotice />
        </div>
        <HostedPwaControls />
        <HostedDirectoryDetail directory={directory} />
      </HubPage>
      {/* Three rows at most, primary last. That is what makes the fold
          assertion hold by construction rather than by a 15-pixel margin, and
          it puts the most-used control nearest the thumb. The group carries no
          margin of its own — all spacing lives on the children, and
          `phone:w-full` is what makes it stacked rows rather than inline-flex
          buttons flowing onto one line at 390px. */}
      <div className={`mt-auto ${PHONE_ANCHORED_ACTIONS_CLASS_NAME}`}>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button
            variant="ghost"
            className="min-h-11 flex-1"
            onClick={() => navigateHub({ kind: "account", section: "security" })}
          >
            <UserRoundIcon aria-hidden /> Account
          </Button>
          <Button
            variant="ghost"
            className="min-h-11 flex-1"
            onClick={() => void hostedHubController.signOut()}
          >
            <LogOutIcon aria-hidden /> Sign out
          </Button>
        </div>
        {/* Exactly one enroll control exists at all times: when the empty state
            owns it, the anchored group drops it. */}
        {isOwner && !empty ? (
          <Button className="mt-3 phone:min-h-11 phone:w-full" onClick={enroll}>
            <ServerIcon aria-hidden /> Enroll node
          </Button>
        ) : null}
        <Button
          className="mt-3 phone:min-h-11 phone:w-full"
          variant="outline"
          disabled={status === "loading"}
          onClick={() => void hostedHubController.refreshDirectory()}
        >
          {status === "loading" ? (
            // Not `ui/spinner.tsx`: its hardcoded `role="status"` would add a live
            // region to a surface whose stale/loading announcements are already
            // deliberate and singular. The label is retained either way.
            <Loader2Icon aria-hidden className="animate-spin motion-reduce:animate-none" />
          ) : (
            <RefreshCwIcon aria-hidden />
          )}
          Refresh nodes
        </Button>
      </div>
    </HubShell>
  );
}
