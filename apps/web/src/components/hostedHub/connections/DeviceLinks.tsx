import type { EnvironmentId } from "@ryco/contracts";
import type { NodeLinkList, NodeLinkOutbound } from "@ryco/contracts/node-links";
import { ArrowRightIcon, LinkIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { cn } from "~/lib/utils";
import { listNodeLinks } from "../../../environments/nodeLinksAccess";
import { useRelativeTimeTick } from "../../../hooks/useRelativeTimeTick";
import { useSettingsDialogStore } from "../../../settingsDialogStore";
import { DeviceIcon } from "../../DeviceIcon";
import { LinkNodesDialog } from "../../settings/LinkNodesDialog";
import { peerLabelOf, type LinkableNode } from "../../settings/LinkedNodesSettings.logic";
import { useLinkableNodes } from "../../settings/useLinkableNodes";
import { Button } from "../../ui/button";
import { shortAge } from "../HostedNodeDisplay.logic";
import { HUB_SURFACE_CLASS_NAME, HubSectionHeading } from "../shell/HubSection";
import { linkRouteKind, ROUTE_NAMES } from "./connections.logic";
import { RouteIcon } from "./RouteIcon";

interface DeviceLink {
  readonly from: LinkableNode;
  readonly link: NodeLinkOutbound;
  readonly to: LinkableNode | null;
}

/**
 * The links the devices hold to each other, which their agents work over
 * (`docs/linked-nodes.md`): from, to, the way it last worked, and what it may
 * do. Read from the connected devices; changed in Settings.
 */
export function DeviceLinks() {
  const nodes = useLinkableNodes();
  const openSettings = useSettingsDialogStore((state) => state.openSettings);
  const [linking, setLinking] = useState(false);
  const [revision, setRevision] = useState(0);
  const nowMs = useRelativeTimeTick(60_000);
  const readable = useMemo(
    () => nodes.filter((node) => node.unavailable === null && !node.needsConnection),
    [nodes],
  );
  const lists = useLinkLists(readable, revision);
  const links = readable.flatMap((from): ReadonlyArray<DeviceLink> =>
    (lists.get(from.key)?.outbound ?? []).map((link) => ({
      from,
      link,
      to: nodes.find((node) => node.environmentId === link.peerEnvironmentId) ?? null,
    })),
  );
  const linkable = nodes.filter((node) => node.unavailable === null);
  if (linkable.length < 2 && links.length === 0) return null;

  return (
    <section className="@container">
      <HubSectionHeading
        title="Between your devices"
        actions={
          <>
            {links.length > 0 ? (
              <Button size="xs" variant="ghost" onClick={() => openSettings("devices")}>
                Manage
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={() => setLinking(true)}>
              <LinkIcon aria-hidden /> Link devices
            </Button>
          </>
        }
      />
      {links.length === 0 ? (
        <p className="text-muted-foreground text-sm leading-relaxed">
          No links yet. Link two devices so an agent on one can read and start threads on the other.
        </p>
      ) : (
        <ul
          role="list"
          className={cn(HUB_SURFACE_CLASS_NAME, "divide-y divide-border/50 overflow-hidden")}
        >
          {links.map(({ from, link, to }) => {
            const kind = linkRouteKind(link);
            return (
              <li
                key={`${from.key}:${link.linkId}`}
                className="grid min-h-15 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 px-4 py-2.5 @2xl:grid-cols-[minmax(0,1fr)_minmax(6rem,11rem)_minmax(0,1fr)_11rem]"
              >
                <LinkEnd node={from} label={from.label} />
                <span
                  className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs"
                  title={
                    kind === null ? "Not used yet" : `Last connected over ${ROUTE_NAMES[kind].name}`
                  }
                >
                  <span aria-hidden className="hidden h-px min-w-3 flex-1 bg-border @2xl:block" />
                  {kind === null ? null : (
                    <RouteIcon
                      kind={kind}
                      className={cn(
                        "size-3.5 shrink-0",
                        link.lastError ? "text-warning-foreground" : "text-success-foreground",
                      )}
                    />
                  )}
                  {kind === null ? null : (
                    <>
                      <span className="truncate">{ROUTE_NAMES[kind].short}</span>
                      <span
                        aria-hidden
                        className="hidden h-px min-w-3 flex-1 bg-border @2xl:block"
                      />
                    </>
                  )}
                  <ArrowRightIcon aria-hidden className="size-3.5 shrink-0 @2xl:-ml-3" />
                </span>
                <LinkEnd node={to} label={peerLabelOf(link, nodes)} />
                <span className="col-span-3 flex flex-wrap gap-x-3 text-muted-foreground text-xs @2xl:col-span-1 @2xl:block @2xl:text-right">
                  <span className="text-foreground @2xl:block">
                    {link.role === "viewer"
                      ? "Agents may read"
                      : link.agentWrites === "ask"
                        ? "Agents work, ask first"
                        : "Agents work freely"}
                  </span>
                  <span>
                    {link.lastError
                      ? "Last try failed"
                      : link.lastConnectedAt
                        ? `Used ${shortAge(Date.parse(link.lastConnectedAt), nowMs)}`
                        : "Not used yet"}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {linking ? (
        <LinkNodesDialog
          open
          repair={null}
          onOpenChange={(open) => {
            if (!open) setLinking(false);
          }}
          nodes={nodes}
          onLinked={() => setRevision((value) => value + 1)}
        />
      ) : null}
    </section>
  );
}

function LinkEnd({ node, label }: { readonly node: LinkableNode | null; readonly label: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden
        className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted"
      >
        <DeviceIcon environmentId={node?.key ?? null} label={label} className="size-3.5" />
      </span>
      <span className="truncate font-medium text-sm">{label}</span>
    </span>
  );
}

/** Each connected device's own list, read again when the devices or their links change. */
function useLinkLists(
  nodes: ReadonlyArray<LinkableNode>,
  revision: number,
): ReadonlyMap<EnvironmentId, NodeLinkList> {
  const [lists, setLists] = useState<ReadonlyMap<EnvironmentId, NodeLinkList>>(() => new Map());
  const keep = useCallback((key: EnvironmentId, list: NodeLinkList) => {
    setLists((current) => new Map(current).set(key, list));
  }, []);
  const keys = nodes.map((node) => node.key).join(" ");
  useEffect(() => {
    let current = true;
    for (const key of keys === "" ? [] : (keys.split(" ") as EnvironmentId[])) {
      listNodeLinks(key).then(
        (list) => {
          if (current) keep(key, list);
        },
        // A device that does not answer keeps what it last said; its line on the map says why.
        () => undefined,
      );
    }
    return () => {
      current = false;
    };
  }, [keep, keys, revision]);
  return lists;
}
