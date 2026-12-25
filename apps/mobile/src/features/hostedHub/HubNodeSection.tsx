import { useState } from "react";
import { DeviceRenameSheet } from "../nodes/DeviceRenameSheet";
import { StackActions, useNavigation } from "@react-navigation/native";
import { Pressable, View } from "react-native";

import {
  getHostedHubApi,
  deriveHostedConnectionStatusIndicator,
  deriveHostedConnectionStatusText,
  type HostedHubNode,
} from "@ryco/client-runtime/authorization";

import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { StatusPill } from "../../components/StatusPill";
import { acquireMobileHostedNode } from "@ryco/mobile-core/hostedHub/acquireNode";
import {
  addMobileDirectAccessLazily,
  removeMobileDirectAccessLazily,
  useMobileLinkedDirectAccess,
} from "../../hostedHub/useLinkedDirectAccess";
import {
  hostedHubController,
  useHostedHubStore,
  useMobileHostedConnectionsStore,
} from "../../hostedHub/state";
import { useMobileE2eeChannelStatus } from "../e2ee/useMobileE2eeSession";
import { useMobileNativeE2eeEnrollmentStatus } from "../e2ee/useMobileNativeE2eeEnrollment";
import { acquireBeforeNodeSecurity } from "@ryco/mobile-core/features/hub/model/acquireBeforeNodeSecurity";
import { exactNodeRouteParams } from "@ryco/mobile-core/features/hub/model/exactNodeRouteModel";
import { useAuthoritativeNodeTrust } from "../home/useAuthoritativeNodeTrust";
import { MachineListRow } from "../nodes/MachineListRow";
import { useEnvironmentServerConfigs } from "../../state/environmentServerConfigs";
import { useHostFreezeNowMs } from "../../state/useHostFreezeNowMs";
import {
  deriveHubNodeSectionModel,
  type HubNodeRowModel,
  type HubNodeSectionModel,
} from "@ryco/mobile-core/features/hub/model/hubMachinesModel";
import { hostedSelectionKey } from "@ryco/mobile-core/features/hub/model/settledHostedStatus";
import { hostedStatusPill } from "./hostedStatusPill";
import { useHostedModeAvailable } from "./useHostedMode";
import { useSettledHostedStatus } from "./useSettledHostedStatus";

/**
 * The hosted plane's half of the environment switcher (plan Task 8).
 *
 * Deliberately a *separate* section from the direct saved devices: the two
 * planes have different selection models (single hosted selection vs. direct
 * multi-connect), different guards, and different refresh cadence (the hosted
 * directory re-polls every 20s from the runtime; the direct catalog does not).
 * Merging them into one list would hide all three.
 *
 * This module touches the hosted plane only — never the direct catalog, the
 * direct registry store, or the direct bearer-token storage. Selection is the
 * controller's `selectNode`; no hosted state is re-derived here, and no status
 * string is hand-written (they come from `deriveHostedConnectionStatus*`).
 */

function ActionPill(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      className="h-11 items-center justify-center rounded-full border border-border px-3 active:opacity-70"
    >
      <Text className="text-xs font-ryco-bold text-foreground">{props.label}</Text>
    </Pressable>
  );
}

/** Presentation only — every decision lives in `deriveHubNodeSectionModel`. */
export function HubNodeSectionView(props: {
  readonly model: HubNodeSectionModel;
  /** Opens a node's own page in the Machines sheet. */
  readonly onOpen: (row: HubNodeRowModel) => void;
}) {
  const { model } = props;
  return (
    <View>
      <View className="flex-row items-center gap-3 px-5 pt-[26px] pb-2">
        <Text className="flex-1 text-sm font-ryco-medium text-foreground-muted">Hub nodes</Text>
        {model.kind === "ready" && model.statusTone !== null ? (
          <StatusPill size="compact" {...hostedStatusPill(model.statusTone)} />
        ) : null}
      </View>

      {model.rows.length > 0 ? (
        <View className="mx-4 overflow-hidden rounded-2xl bg-card">
          {model.rows.map((row, index) => (
            <MachineListRow
              key={row.nodeId}
              environmentId={row.environmentId}
              platformOs={row.platformOs}
              label={row.label}
              facts={row.facts}
              showDivider={index > 0}
              onPress={() => props.onOpen(row)}
            />
          ))}
        </View>
      ) : null}

      {model.empty ? (
        <View className="px-5 py-8">
          <EmptyState
            variant="plain"
            title={model.empty.title}
            detail={model.empty.detail}
            actionLabel={model.signIn ? "Continue in browser" : undefined}
            onAction={model.signIn}
          />
        </View>
      ) : null}

      {model.allNodes || model.refresh || model.retry ? (
        <View className="mx-4 mt-3 flex-row gap-2">
          {model.allNodes ? <ActionPill label="All nodes" onPress={model.allNodes} /> : null}
          {model.refresh ? <ActionPill label="Refresh" onPress={model.refresh} /> : null}
          {model.retry ? <ActionPill label="Retry" onPress={model.retry} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * The Hub nodes as the Machines sheet shows them: the section's model, live, and the node
 * the rename sheet is open for. The sheet draws both the list and a node's own page from it.
 */
export function useHubNodeSection(props: { readonly query?: string } = {}): {
  readonly model: HubNodeSectionModel;
  readonly renameTarget: HostedHubNode | null;
  readonly closeRename: () => void;
} {
  const navigation = useNavigation();
  const [renameTarget, setRenameTarget] = useState<HostedHubNode | null>(null);
  const state = useHostedHubStore((current) => current);
  const connections = useMobileHostedConnectionsStore((current) => current.selectedNodes);
  // Shared with the other hosted surfaces: it drives the single memoized
  // `ensureMobileHostedSession()` and reports the runtime's own availability
  // flag, so a direct-only build (or a device with no usable hardware key)
  // renders the disabled state instead of a tappable-but-broken row.
  const available = useHostedModeAvailable();
  // docs/relay-e2ee-protocol.md §12.2: the pill beside a node says what §4.4
  // locked, so a fallen-back channel reads `Legacy` here and not `Online`.
  const e2eeStatus = useMobileE2eeChannelStatus(state.selectedNode?.environmentId ?? null);
  const nativeDeviceSecurityStatus = useMobileNativeE2eeEnrollmentStatus();
  const trustByEnvironmentId = useAuthoritativeNodeTrust(
    state.nodes.map((node) => ({ environmentId: node.environmentId, nodeId: node.id })),
  );

  // Settling is applied to the DERIVED pair, not to any input of the
  // derivation: re-targeting the hosted connection walks the chip through up to
  // seven step labels in a few hundred milliseconds, and this collapses that
  // walk without ever changing, delaying, or softening a mandatory claim
  // (§12.2 `Legacy`, §13.1 `Not verified` are settled states and display at
  // once). The selected row's tone reads the same settled pair through
  // `base.statusTone`, so the row and the pill cannot disagree.
  const statusInput = {
    browserStatus: state.browserStatus,
    sessionStatus: state.sessionStatus,
    selectionStatus: state.selectionStatus,
    transportStatus: state.transportStatus,
    e2eeStatus,
    nativeDeviceSecurityStatus,
  };
  // Linked direct access as the hosted runtime publishes it: this section never
  // reads the direct catalog, where the links themselves are kept.
  const directAccess = useMobileLinkedDirectAccess();
  const serverConfigs = useEnvironmentServerConfigs();
  const freezeNowMs = useHostFreezeNowMs(
    Array.from(serverConfigs.values(), (config) => config.lastEventLoopStall),
  );
  const settledStatus = useSettledHostedStatus({
    indicator: deriveHostedConnectionStatusIndicator(statusInput),
    statusText: deriveHostedConnectionStatusText(statusInput),
    selectionKey: hostedSelectionKey(state.selectedNode),
  });

  const model = deriveHubNodeSectionModel({
    state,
    connections,
    hostFreeze: {
      lastEventLoopStall: (environmentId) => serverConfigs.get(environmentId)?.lastEventLoopStall,
      nowMs: freezeNowMs,
    },
    available,
    e2eeStatus,
    nativeDeviceSecurityStatus,
    settledStatus,
    actions: {
      renameNode: setRenameTarget,
      selectNode: acquireMobileHostedNode,
      addDirectAccess: addMobileDirectAccessLazily,
      removeDirectAccess: removeMobileDirectAccessLazily,
      openAccess: (node) =>
        navigation.navigate("MachineAccess", { environmentId: node.environmentId }),
      openSecurityPage: (node) =>
        navigation.dispatch(StackActions.push("SettingsNodeSecurity", exactNodeRouteParams(node))),
      returnToDirectory: () => hostedHubController.returnToDirectory(),
      refreshDirectory: () => hostedHubController.refreshDirectory(),
      retrySelectedNode: () => hostedHubController.retrySelectedNode(),
      openNodeSecurity: (node) =>
        acquireBeforeNodeSecurity({
          nodeId: node.id,
          acquireNode: acquireMobileHostedNode,
          openSecurity: () =>
            navigation.navigate("SettingsNodeSecurity", exactNodeRouteParams(node)),
        }),
    },
    // Sign-in uses the same full-screen native identity surface as the root gate.
    onSignIn: () => navigation.navigate("Access"),
    query: props.query,
    trustByEnvironmentId,
    directAccess,
  });

  // The rename sheet stays open only while this device may still rename the node.
  const renamable =
    renameTarget !== null &&
    state.accountStatus === "authenticated" &&
    state.nodes.some(
      (node) =>
        node.id === renameTarget.id && node.effectiveRole === "owner" && node.revokedAt === null,
    );
  return {
    model,
    renameTarget: renamable ? renameTarget : null,
    closeRename: () => setRenameTarget(null),
  };
}

/** Renames a Hub node for everyone who can reach it (owners only, `useHubNodeSection`). */
export function HubNodeRenameSheet(props: {
  readonly target: HostedHubNode;
  readonly onClose: () => void;
}) {
  return (
    <DeviceRenameSheet
      key={props.target.id}
      label={props.target.label}
      onClose={props.onClose}
      onSave={async (label) => {
        await getHostedHubApi().renameNode(props.target.id, label);
        await hostedHubController.refreshDirectory();
      }}
    />
  );
}
