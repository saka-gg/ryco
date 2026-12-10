import { MonitorSmartphoneIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { getRoutedHostedNode, subscribeRoutedHostedNode } from "~/hostedHub/nodeRoutes";
import { useHostedHubStore } from "~/hostedHub/state";

import { StatePanel } from "../settings/statistics/parts";
import { HostedNodeChooser } from "./HostedNodeChooser";

/**
 * Hosted, with the selection cursor on no node: a reload or a new tab on
 * a node-scoped page (Tasks, Issues), whose address names no node. Once the directory has answered, and no
 * older address is moving the cursor to its node, the page offers the nodes to
 * choose from.
 */
export function HostedChooseNodePanel(props: { readonly description?: string }) {
  const routedNodeId = useSyncExternalStore(
    subscribeRoutedHostedNode,
    () => getRoutedHostedNode().nodeId,
    () => null,
  );
  const directorySettled = useHostedHubStore(
    (state) => state.directoryStatus === "ready" || state.directoryStatus === "stale",
  );
  if (routedNodeId !== null || !directorySettled) return null;
  return (
    <StatePanel
      icon={MonitorSmartphoneIcon}
      title="Choose a device"
      description={
        props.description ?? "Tasks belong to one device. Open a thread on it, or choose it here."
      }
      action={<HostedNodeChooser label="Devices" />}
    />
  );
}
