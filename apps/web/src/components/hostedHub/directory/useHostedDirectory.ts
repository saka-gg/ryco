import {
  HOSTED_NODE_REVOKE_REASON_CODE,
  hostedNodeRevokedNotice,
} from "@ryco/client-runtime/machineAccess/hostedNodeRevoke";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { hostedHubApi } from "../../../hostedHub/api";
import {
  clearHubNodeDetailRequest,
  peekHubNodeDetailRequest,
} from "../../../hostedHub/hubNodeDetailRequest";
import {
  selectHostedNodeRoute,
  useHostedNodeRouteNotice,
} from "../../../hostedHub/nodeRouteOrchestrator";
import { hostedHubController, useHostedHubStore } from "../../../hostedHub/state";
import type { HostedHubNode } from "../../../hostedHub/types";

/**
 * The account's devices and what a person may do with them, for the two
 * surfaces that show them: the Hub's home, and the frozen phone tier's list.
 * Both read the same store, open the same detail sheet and report a revocation
 * the same way; only the presentation differs.
 */
export function useHostedDirectory() {
  const { nodes, status, browserStatus, error, account, selection } = useHostedHubStore(
    useShallow((state) => ({
      nodes: state.nodes,
      status: state.directoryStatus,
      browserStatus: state.browserStatus,
      error: state.errorMessage,
      account: state.account,
      selection: state.selectionStatus,
    })),
  );
  const routeNotice = useHostedNodeRouteNotice();
  const navigate = useNavigate();
  // The *id*, never the node object. `listNodes` polls every 20 seconds and
  // replaces every row, so a captured `HostedHubNode` is a snapshot of the
  // moment the sheet was opened and stops tracking the machine it describes: a
  // revocation that lands while the sheet is up would leave `Connect` enabled
  // against a `revokedAt` the poll had already set, and the sheet would keep
  // printing an "Online" status, a superseded client version, and a heartbeat
  // age that grows for a node that is heartbeating the whole time.
  const [detailNodeId, setDetailNodeId] = useState<string | null>(peekHubNodeDetailRequest);
  // A device's Access tab in settings opened this surface for its node: shown once.
  useEffect(() => clearHubNodeDetailRequest(), []);
  // Set when `revokeNode` RESOLVES, not when a row stops being rendered.
  //
  // A revocation is the one action here that cannot be taken back, and the only
  // evidence it happened used to be the row disappearing — which is evidence the
  // client is not entitled to. The re-read that removes the row settles its own
  // failures into `directoryStatus` and leaves `nodes` exactly as it found them,
  // so a Hub restart or a blip in the second after the commit leaves an
  // unchanged list, a closed dialog, and nothing said: indistinguishable from
  // having cancelled.
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);

  const select = useCallback(
    async (node: HostedHubNode) => {
      // With the hosted node history installed, selection opens home with the
      // cursor on the node; home names no node, so the address carries none.
      if (selectHostedNodeRoute(node.id)) return;
      await navigate({ to: "/", replace: true });
      await hostedHubController.selectNode(node.id);
    },
    [navigate],
  );

  const rename = async (node: HostedHubNode, label: string) => {
    await hostedHubApi.renameNode(node.id, label);
    await hostedHubController.refreshDirectory();
  };

  const revoke = async (node: HostedHubNode) => {
    // The Hub answers first, and only then is the list re-read. Nothing
    // here removes the row ahead of that answer: an optimistic removal
    // that has to be undone is a worse report of a refused revocation than
    // a control that stayed busy, and this is the one action in the
    // directory that cannot be taken back if it did land.
    //
    // The row goes away because the node stops being in the directory at
    // all — `authorizedDirectoryEntry` resolves to nothing once `revokedAt`
    // is set — so this needs no removal of its own. `refreshDirectory`
    // settles its own failures into `directoryStatus`, so only the
    // mutation above can reject here, and only its failure reaches the
    // confirmation.
    //
    // WHICH IS ALSO WHY THE ROW IS NOT THE RECEIPT. That same swallowed
    // failure leaves `nodes` untouched, so the re-read below is allowed to
    // return a list that still has this node on it. The acknowledgement is
    // therefore taken from `revokeNode` resolving — the one fact the
    // client actually has — and is set before the re-read is even
    // attempted.
    await hostedHubApi.revokeNode(node.id, HOSTED_NODE_REVOKE_REASON_CODE);
    setRevokedNotice(hostedNodeRevokedNotice(node.label));
    await hostedHubController.refreshDirectory();
    // Load-bearing exactly when the refresh above failed or came back
    // stale: `detailNode` is re-resolved from `nodes` every render, so on
    // the happy path the sheet closes itself. On the unhappy one this is
    // the only thing standing between the owner and a live Revoke button
    // on a machine that has just been revoked.
    setDetailNodeId(null);
  };

  return {
    nodes,
    status,
    browserStatus,
    error,
    account,
    selection,
    routeNotice,
    revokedNotice,
    isOwner: account?.role === "owner",
    /** Known to have no devices, rather than not read yet. */
    empty: status === "ready" && nodes.length === 0,
    // Re-resolved on every render, so the sheet reads the same store the rows
    // under it read. A node that leaves the directory entirely closes the sheet
    // rather than stranding it on a machine this account can no longer see.
    detailNode:
      detailNodeId === null
        ? null
        : (nodes.find((candidate) => candidate.id === detailNodeId) ?? null),
    openDetail: setDetailNodeId,
    select,
    rename,
    revoke,
  };
}

export type HostedDirectory = ReturnType<typeof useHostedDirectory>;
