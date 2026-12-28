// FILE: LinkedNodesSettings.tsx
// Purpose: Settings → Devices & connections → Linked devices: for every node this app owns and that serves
//          link RPCs, the links it holds in both directions (role, Ask/Auto for agent writes,
//          last connection, direct and/or through the Hub, Remove), and the "Link devices"
//          dialog.
// Layer: Web UI, its own lazily loaded chunk. Orchestration: `@ryco/client-runtime/nodeLinks`.

import {
  describeNodeLinkError,
  removeNodeLink,
  updateNodeLinkAgentWrites,
} from "@ryco/client-runtime/nodeLinks";
import { settingsNodeLinksMessages } from "@ryco/client-runtime/i18n/messages/settingsNodeLinks";
import type { EnvironmentId } from "@ryco/contracts";
import type {
  NodeLinkDirection,
  NodeLinkId,
  NodeLinkInbound,
  NodeLinkList,
  NodeLinkOutbound,
} from "@ryco/contracts/node-links";
import { LinkIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import { isHostedHubMode } from "../../env";
import { listNodeLinks, withNodeLinks } from "../../environments/nodeLinksAccess";
import { hostedWebConnectionScopes } from "../../hostedHub/hostedConnectionScopes";
import { retainDesktopWorkspaceInteractiveScope } from "../../platform/desktopWorkspace";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { LinkNodesDialog } from "./LinkNodesDialog";
import {
  linkTransportsOf,
  peerLabelOf,
  peerLinkState,
  resolveInboundLinkAliases,
  type LinkRepair,
  type LinkableNode,
} from "./LinkedNodesSettings.logic";
import { SettingsBlock, SettingsRow, SettingsSection } from "./settingsLayout";
import { linkableNodeReason, useLinkableNodes } from "./useLinkableNodes";

export function LinkedNodesSettings() {
  const t = useTranslation(settingsNodeLinksMessages);
  const nodes = useLinkableNodes();
  const [dialog, setDialog] = useState<LinkRepair | "new" | null>(null);
  // Bumped after a change so every node's list is read again: a link touches two nodes.
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const linkable = nodes.filter((node) => node.unavailable === null);
  // The devices above say which one is offline; what else keeps one from linking is said here.
  const unavailable = nodes.filter(
    (node) => node.unavailable !== null && node.unavailable !== "offline",
  );

  return (
    <SettingsSection
      title={t("section.title")}
      description={t("section.description")}
      headerAction={
        <Button
          size="xs"
          variant="outline"
          disabled={linkable.length < 2}
          onClick={() => setDialog("new")}
        >
          <LinkIcon className="size-3" />
          {t("section.link")}
        </Button>
      }
    >
      {linkable.length < 2 ? (
        <SettingsBlock>
          <p className="text-xs text-muted-foreground">{t("section.noNodes")}</p>
        </SettingsBlock>
      ) : null}
      {linkable.map((node) => (
        <LinkConnection key={node.key} node={node} />
      ))}
      <LinkLists
        key={JSON.stringify([
          revision,
          linkable
            .filter((node) => !node.needsConnection)
            .map((node) => [node.key, node.environmentId, node.hubEnvironmentId]),
        ])}
        nodes={nodes}
        onChanged={refresh}
        onRepair={setDialog}
      />
      {unavailable.length > 0 ? (
        <SettingsBlock className="text-xs text-muted-foreground/80">
          {unavailable.map((node) => linkableNodeReason(t, node)).join(" · ")}
        </SettingsBlock>
      ) : null}
      {dialog ? (
        <LinkNodesDialog
          open
          repair={dialog === "new" ? null : dialog}
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          nodes={nodes}
          onLinked={refresh}
        />
      ) : null}
    </SettingsSection>
  );
}

// Listing many devices must not open them all. Keep just a requested connection
// while the owner is looking at this page, including after its identity arrives.
function LinkConnection({ node }: { readonly node: LinkableNode }) {
  const t = useTranslation(settingsNodeLinksMessages);
  const [requested, setRequested] = useState(false);
  useEffect(() => {
    if (!requested) return;
    return isHostedHubMode()
      ? hostedWebConnectionScopes.retain(node.key, { type: "interactive" })
      : retainDesktopWorkspaceInteractiveScope(node.key);
  }, [node.key, requested]);
  useEffect(() => {
    if (!requested || !node.needsConnection) return;
    const timer = window.setTimeout(() => {
      setRequested(false);
      toastManager.add({ type: "error", title: t("node.timeout", { node: node.label }) });
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [node.needsConnection, node.label, requested, t]);
  if (!node.needsConnection) return null;
  return (
    <SettingsRow
      title={node.label}
      control={
        <Button size="xs" variant="outline" disabled={requested} onClick={() => setRequested(true)}>
          {requested ? t("node.loading") : t("node.connect")}
        </Button>
      }
    />
  );
}

interface ListProps {
  readonly nodes: ReadonlyArray<LinkableNode>;
  readonly onChanged: () => void;
  readonly onRepair: (repair: LinkRepair) => void;
}

// Each node publishes its answer independently. Changing the set of connected
// servers or refreshing remounts this group so a stale answer cannot pair rows.
function LinkLists(props: ListProps) {
  const t = useTranslation(settingsNodeLinksMessages);
  const [reported, setLists] = useState<ReadonlyMap<EnvironmentId, NodeLinkList>>(() => new Map());
  const [failures, setFailures] = useState<ReadonlyMap<EnvironmentId, string>>(() => new Map());
  const lists = useMemo(
    () => resolveInboundLinkAliases(reported, props.nodes),
    [reported, props.nodes],
  );
  const loaded = useCallback((id: EnvironmentId, list: NodeLinkList) => {
    setLists((current) => new Map(current).set(id, list));
  }, []);
  const failed = useCallback((id: EnvironmentId, message: string) => {
    setFailures((current) => new Map(current).set(id, message));
  }, []);
  const connected = props.nodes.filter(
    (node) => node.unavailable === null && !node.needsConnection,
  );
  const loading = connected.some(
    ({ environmentId }) => !lists.has(environmentId) && !failures.has(environmentId),
  );
  const nothing =
    failures.size === 0 &&
    connected.every(({ environmentId }) => {
      const list = lists.get(environmentId);
      return !list || (list.outbound.length === 0 && list.inbound.length === 0);
    });
  return (
    <>
      {connected.map((node) => (
        <NodeLinksBlock
          {...props}
          key={node.key}
          node={node}
          lists={lists}
          loadError={failures.get(node.environmentId) ?? null}
          onLoaded={loaded}
          onLoadFailed={failed}
        />
      ))}
      {/* Said once for all of them: a device without links has nothing of its own to show. */}
      {nothing && connected.length >= 2 ? (
        <SettingsBlock className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {loading ? <Spinner className="size-3" /> : null}
          {t(loading ? "node.loading" : "section.empty")}
        </SettingsBlock>
      ) : null}
    </>
  );
}

interface PendingRemoval {
  readonly linkId: NodeLinkId;
  readonly direction: NodeLinkDirection;
  readonly peer: string;
  readonly pairedTarget?: EnvironmentId | undefined;
}

function NodeLinksBlock(
  props: ListProps & {
    readonly node: LinkableNode;
    readonly lists: ReadonlyMap<EnvironmentId, NodeLinkList>;
    readonly loadError: string | null;
    readonly onLoaded: (id: EnvironmentId, list: NodeLinkList) => void;
    readonly onLoadFailed: (id: EnvironmentId, message: string) => void;
  },
) {
  const { node, nodes, lists, loadError, onLoaded, onLoadFailed, onChanged } = props;
  const t = useTranslation(settingsNodeLinksMessages);
  const [busy, setBusy] = useState<{
    readonly linkId: NodeLinkId;
    readonly kind: "remove" | "update";
  } | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);

  useEffect(() => {
    let active = true;
    listNodeLinks(node.key).then(
      (list) => {
        if (active) onLoaded(node.environmentId, list);
      },
      (error: unknown) => {
        if (active) onLoadFailed(node.environmentId, describeNodeLinkError(error).message);
      },
    );
    return () => {
      active = false;
    };
  }, [node.key, node.environmentId, onLoaded, onLoadFailed]);

  const change = async (
    linkId: NodeLinkId,
    run: Parameters<typeof withNodeLinks>[1],
    kind: "remove" | "update",
    pairedTarget?: EnvironmentId,
  ) => {
    setBusy({ linkId, kind });
    try {
      // Revoke the grant before dropping the source record. A failed
      // revocation leaves the owner a visible link to retry.
      if (pairedTarget)
        await withNodeLinks(pairedTarget, (api) => removeNodeLink(api, linkId, "inbound"));
      await withNodeLinks(node.key, run);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t(kind === "remove" ? "remove.failed" : "update.failed", {
          message: describeNodeLinkError(error).message,
        }),
      });
    }
    // The catch above swallows every failure, so this always runs.
    setBusy(null);
    onChanged();
  };

  const list = lists.get(node.environmentId);
  const incoming =
    list?.inbound.filter((link) => peerLinkState(node.environmentId, link, lists) !== "paired") ??
    [];
  if (loadError === null && !list?.outbound.length && incoming.length === 0) return null;
  return (
    <SettingsBlock className="space-y-2" data-node-links={node.key}>
      <h3 className="text-[13px] font-medium text-foreground">{node.label}</h3>
      {loadError !== null ? (
        <p className="flex items-center gap-2 text-xs text-destructive-foreground">
          {t("node.loadFailed", { message: loadError })}
          <Button size="xs" variant="ghost" onClick={onChanged}>
            {t("node.retry")}
          </Button>
        </p>
      ) : null}
      {list && (list.outbound.length > 0 || incoming.length > 0) ? (
        <ul className="divide-y divide-border/60 rounded-md border border-border/60">
          {list.outbound.map((link) => {
            const state = peerLinkState(node.environmentId, link, lists);
            const target = nodes.find(
              (other) =>
                other.environmentId === link.peerEnvironmentId && other.unavailable === null,
            );
            return (
              <OutboundLinkItem
                key={`out-${link.linkId}`}
                missing={state === "missing"}
                onRepair={
                  target && (state === "missing" || link.lastError)
                    ? () =>
                        props.onRepair({
                          source: node.key,
                          target: target.key,
                          role: link.role,
                          ask: link.agentWrites === "ask",
                        })
                    : undefined
                }
                link={link}
                nodeLabel={node.label}
                peerLabel={peerLabelOf(link, nodes)}
                busy={busy?.linkId === link.linkId ? busy.kind : null}
                onAgentWritesChange={(ask) =>
                  void change(
                    link.linkId,
                    (api) => updateNodeLinkAgentWrites(api, link.linkId, ask ? "ask" : "auto"),
                    "update",
                  )
                }
                onRemove={() =>
                  setPendingRemoval({
                    linkId: link.linkId,
                    direction: "outbound",
                    pairedTarget: state === "paired" ? target?.key : undefined,
                    peer: peerLabelOf(link, nodes),
                  })
                }
              />
            );
          })}
          {incoming.map((link) => (
            <InboundLinkItem
              key={`in-${link.linkId}`}
              missing={peerLinkState(node.environmentId, link, lists) === "missing"}
              link={link}
              nodeLabel={node.label}
              peerLabel={peerLabelOf(link, nodes)}
              busy={busy?.linkId === link.linkId ? busy.kind : null}
              onRemove={() =>
                setPendingRemoval({
                  linkId: link.linkId,
                  direction: "inbound",
                  peer: peerLabelOf(link, nodes),
                })
              }
            />
          ))}
        </ul>
      ) : null}
      <AlertDialog
        open={pendingRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemoval(null);
        }}
      >
        {pendingRemoval ? (
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {pendingRemoval.direction === "outbound"
                  ? t("remove.outboundTitle", { node: node.label, peer: pendingRemoval.peer })
                  : t("remove.inboundTitle", { node: node.label, peer: pendingRemoval.peer })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {pendingRemoval.direction === "outbound"
                  ? t(
                      pendingRemoval.pairedTarget
                        ? "remove.pairedDescription"
                        : "remove.outboundDescription",
                      {
                        node: node.label,
                        peer: pendingRemoval.peer,
                      },
                    )
                  : t("remove.inboundDescription", {
                      node: node.label,
                      peer: pendingRemoval.peer,
                    })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                {t("remove.cancel")}
              </AlertDialogClose>
              <Button
                variant="destructive"
                onClick={() => {
                  const removal = pendingRemoval;
                  setPendingRemoval(null);
                  void change(
                    removal.linkId,
                    (api) => removeNodeLink(api, removal.linkId, removal.direction),
                    "remove",
                    removal.pairedTarget,
                  );
                }}
              >
                {t("remove.action")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        ) : null}
      </AlertDialog>
    </SettingsBlock>
  );
}

function LinkItem(props: {
  readonly title: string;
  readonly detail: string;
  readonly error?: string | null;
  readonly busy: "remove" | "update" | null;
  readonly onRemove: () => void;
  readonly children?: ReactNode;
}) {
  const t = useTranslation(settingsNodeLinksMessages);
  return (
    <li className="flex min-w-0 flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium text-foreground">{props.title}</p>
        <p className="truncate text-[11.5px] text-muted-foreground">{props.detail}</p>
        {props.error ? (
          <p className="text-[11.5px] text-destructive-foreground">{props.error}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {props.children}
        <Button size="xs" variant="ghost" disabled={props.busy !== null} onClick={props.onRemove}>
          {props.busy === "remove" ? t("remove.removing") : t("remove.action")}
        </Button>
      </div>
    </li>
  );
}

function OutboundLinkItem(props: {
  readonly link: NodeLinkOutbound;
  readonly missing: boolean;
  readonly onRepair: (() => void) | undefined;
  readonly nodeLabel: string;
  readonly peerLabel: string;
  readonly busy: "remove" | "update" | null;
  readonly onAgentWritesChange: (ask: boolean) => void;
  readonly onRemove: () => void;
}) {
  const { link } = props;
  const t = useTranslation(settingsNodeLinksMessages);
  const formatters = useLocaleFormatters();
  const [nowMs] = useState(() => Date.now());
  const connection = link.lastConnectedAt
    ? t("outbound.lastConnected", {
        time: formatters.relativeTime(link.lastConnectedAt, nowMs, "long"),
      })
    : t("outbound.neverConnected");
  const role = t(`role.${link.role}`);
  // Shown once the node states them: an older node's link goes directly only.
  const detail = link.transports
    ? t("link.detailTransports", {
        role,
        state: connection,
        transports: formatters.list(
          linkTransportsOf(link).map((transport) => t(`transport.${transport}`)),
        ),
      })
    : t("link.detail", { role, state: connection });
  return (
    <LinkItem
      title={t(props.missing ? "outbound.broken" : "outbound.title", {
        node: props.nodeLabel,
        peer: props.peerLabel,
      })}
      detail={detail}
      error={
        props.missing
          ? t("outbound.missing", { peer: props.peerLabel })
          : link.lastError
            ? t("outbound.lastError", { message: link.lastError })
            : null
      }
      busy={props.busy}
      onRemove={props.onRemove}
    >
      {props.onRepair ? (
        <Button size="xs" variant="outline" disabled={props.busy !== null} onClick={props.onRepair}>
          {t("outbound.repair")}
        </Button>
      ) : null}
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        {t("outbound.ask")}
        <Switch
          checked={link.agentWrites === "ask"}
          disabled={props.busy !== null}
          aria-label={t("outbound.askLabel", { node: props.nodeLabel, peer: props.peerLabel })}
          onCheckedChange={(checked) => props.onAgentWritesChange(checked)}
        />
      </label>
    </LinkItem>
  );
}

function InboundLinkItem(props: {
  readonly link: NodeLinkInbound;
  readonly missing: boolean;
  readonly nodeLabel: string;
  readonly peerLabel: string;
  readonly busy: "remove" | "update" | null;
  readonly onRemove: () => void;
}) {
  const { link } = props;
  const t = useTranslation(settingsNodeLinksMessages);
  const formatters = useLocaleFormatters();
  const [nowMs] = useState(() => Date.now());
  const state = props.missing
    ? t("inbound.unused", { peer: props.peerLabel })
    : link.redeemedAt
      ? t("inbound.redeemed", { time: formatters.relativeTime(link.redeemedAt, nowMs, "long") })
      : link.peerLinkKey
        ? t("inbound.authorized")
        : t("inbound.pending", { peer: props.peerLabel });
  return (
    <LinkItem
      title={t("inbound.title", { node: props.nodeLabel, peer: props.peerLabel })}
      detail={t("link.detail", { role: t(`role.${link.role}`), state })}
      busy={props.busy}
      onRemove={props.onRemove}
    />
  );
}
