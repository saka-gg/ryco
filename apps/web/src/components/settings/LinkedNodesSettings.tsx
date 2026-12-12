// FILE: LinkedNodesSettings.tsx
// Purpose: Settings → All devices → Linked nodes: for every node this app owns and that serves
//          link RPCs, the links it holds in both directions (role, Ask/Auto for agent writes,
//          last connection, direct and/or through the Hub, Remove), the nodes that can't be
//          linked with their reason, and the "Link nodes" dialog.
// Layer: Web UI, its own lazily loaded chunk. Orchestration: `@ryco/client-runtime/nodeLinks`.

import {
  describeNodeLinkError,
  removeNodeLink,
  updateNodeLinkAgentWrites,
} from "@ryco/client-runtime/nodeLinks";
import { settingsNodeLinksMessages } from "@ryco/client-runtime/i18n/messages/settingsNodeLinks";
import type {
  NodeLinkDirection,
  NodeLinkId,
  NodeLinkInbound,
  NodeLinkList,
  NodeLinkOutbound,
} from "@ryco/contracts/node-links";
import { LinkIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import { listNodeLinks, withNodeLinks } from "../../environments/nodeLinksAccess";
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
import { linkTransportsOf, peerLabelOf, type LinkableNode } from "./LinkedNodesSettings.logic";
import { SettingsBlock, SettingsRow, SettingsSection } from "./settingsLayout";
import { linkableNodeReason, useLinkableNodes } from "./useLinkableNodes";

export function LinkedNodesSettings() {
  const t = useTranslation(settingsNodeLinksMessages);
  const nodes = useLinkableNodes();
  const [dialogOpen, setDialogOpen] = useState(false);
  // Bumped after a change so every node's list is read again: a link touches two nodes.
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const linkable = nodes.filter((node) => node.unavailable === null);
  const unavailable = nodes.filter((node) => node.unavailable !== null);

  return (
    <SettingsSection
      title={t("section.title")}
      description={t("section.description")}
      headerAction={
        <Button
          size="xs"
          variant="outline"
          disabled={linkable.length < 2}
          onClick={() => setDialogOpen(true)}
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
        <NodeLinksBlock
          key={node.key}
          node={node}
          nodes={nodes}
          revision={revision}
          onChanged={refresh}
        />
      ))}
      {unavailable.map((node) => (
        <SettingsRow
          key={node.key}
          className="opacity-70"
          title={node.label}
          description={linkableNodeReason(t, node)}
        />
      ))}
      {dialogOpen ? (
        <LinkNodesDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          nodes={nodes}
          onLinked={refresh}
        />
      ) : null}
    </SettingsSection>
  );
}

/** A node's last list answer, for the request (`token`) it answered. */
interface LoadState {
  readonly token: string;
  readonly result:
    | { readonly status: "error"; readonly message: string }
    | { readonly status: "ready"; readonly list: NodeLinkList };
}

interface PendingRemoval {
  readonly linkId: NodeLinkId;
  readonly direction: NodeLinkDirection;
  readonly peer: string;
}

function NodeLinksBlock(props: {
  readonly node: LinkableNode;
  readonly nodes: ReadonlyArray<LinkableNode>;
  readonly revision: number;
  readonly onChanged: () => void;
}) {
  const { node, nodes, revision, onChanged } = props;
  const t = useTranslation(settingsNodeLinksMessages);
  const [state, setState] = useState<LoadState | null>(null);
  const [reload, setReload] = useState(0);
  // Every list request: a change anywhere (`revision`) or a retry here (`reload`) asks again.
  const token = `${node.key}:${revision}:${reload}`;
  const [busy, setBusy] = useState<{
    readonly linkId: NodeLinkId;
    readonly kind: "remove" | "update";
  } | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);

  useEffect(() => {
    let active = true;
    listNodeLinks(node.key).then(
      (list) => {
        if (active) setState({ token, result: { status: "ready", list } });
      },
      (error: unknown) => {
        if (active) {
          setState({
            token,
            result: { status: "error", message: describeNodeLinkError(error).message },
          });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [node.key, token]);

  const change = async (
    linkId: NodeLinkId,
    run: Parameters<typeof withNodeLinks>[1],
    kind: "remove" | "update",
  ) => {
    setBusy({ linkId, kind });
    try {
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

  // A re-read keeps showing the last list until its answer arrives.
  const list = state?.result.status === "ready" ? state.result.list : null;
  const loadError =
    state?.token === token && state.result.status === "error" ? state.result.message : null;
  const loading = list === null && loadError === null;
  return (
    <SettingsBlock className="space-y-2" data-node-links={node.key}>
      <h3 className="text-[13px] font-medium text-foreground">{node.label}</h3>
      {loading ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner className="size-3" />
          {t("node.loading")}
        </p>
      ) : null}
      {loadError !== null ? (
        <p className="flex items-center gap-2 text-xs text-destructive-foreground">
          {t("node.loadFailed", { message: loadError })}
          <Button size="xs" variant="ghost" onClick={() => setReload((value) => value + 1)}>
            {t("node.retry")}
          </Button>
        </p>
      ) : null}
      {list && list.outbound.length === 0 && list.inbound.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("node.none")}</p>
      ) : null}
      {list && (list.outbound.length > 0 || list.inbound.length > 0) ? (
        <ul className="divide-y divide-border/60 rounded-md border border-border/60">
          {list.outbound.map((link) => (
            <OutboundLinkItem
              key={`out-${link.linkId}`}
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
                  peer: peerLabelOf(link, nodes),
                })
              }
            />
          ))}
          {list.inbound.map((link) => (
            <InboundLinkItem
              key={`in-${link.linkId}`}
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
                  ? t("remove.outboundDescription", {
                      node: node.label,
                      peer: pendingRemoval.peer,
                    })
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
      <div className="flex shrink-0 items-center gap-3">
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
      title={t("outbound.title", { node: props.nodeLabel, peer: props.peerLabel })}
      detail={detail}
      error={link.lastError ? t("outbound.lastError", { message: link.lastError }) : null}
      busy={props.busy}
      onRemove={props.onRemove}
    >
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
  readonly nodeLabel: string;
  readonly peerLabel: string;
  readonly busy: "remove" | "update" | null;
  readonly onRemove: () => void;
}) {
  const { link } = props;
  const t = useTranslation(settingsNodeLinksMessages);
  const formatters = useLocaleFormatters();
  const [nowMs] = useState(() => Date.now());
  const state = link.redeemedAt
    ? t("inbound.redeemed", { time: formatters.relativeTime(link.redeemedAt, nowMs, "long") })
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
