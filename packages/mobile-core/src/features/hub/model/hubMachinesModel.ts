import {
  describeHostFreeze,
  describeOfflineSince,
  diagnoseNodeRoute,
} from "@ryco/client-runtime/connection";
import {
  deriveHostedAccountStatusText,
  deriveHostedConnectionStatusIndicator,
  deriveHostedConnectionStatusText,
  HOSTED_CONNECTION_STATUS_INDICATORS,
  resolveHostedRpcCapability,
  type HostedE2eeChannelStatus,
  type HostedHubNode,
  type HostedHubState,
  type HostedNativeDeviceSecurityStatus,
} from "@ryco/client-runtime/authorization";
import type { WorkspaceNativeTrustState } from "@ryco/client-runtime/state/workspace";
import type { RelayEffectiveRole, ServerEventLoopStall } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";

import type { MobileHostedConnectionState } from "../../../connection/hostedConnectionCoordinator.ts";
import type { HubMachineFacts } from "../../connection/model/machinesSheetModel.ts";
import { hostedMachineTone, hostedStatusTone, type HostedStatusTone } from "./hostedAuthModel.ts";
import type { SettledHostedStatus } from "./settledHostedStatus.ts";

const ROLE_LABELS: Record<RelayEffectiveRole, string> = {
  viewer: "Viewer",
  operator: "Operator",
  owner: "Owner",
};

const ONLINE_TONE: HostedStatusTone = {
  label: "Online",
  tone: "success",
};
const OFFLINE_TONE: HostedStatusTone = {
  label: "Offline",
  tone: "neutral",
};
const REVOKED_TONE: HostedStatusTone = {
  label: "Revoked",
  tone: "danger",
};

/** Actions the section drives. Structural so tests can pass a fake controller. */
export interface HubNodeSectionActions {
  readonly selectNode: (nodeId: string) => unknown;
  readonly returnToDirectory: () => unknown;
  readonly refreshDirectory: () => unknown;
  readonly retrySelectedNode: () => unknown;
  readonly renameNode?: (node: HostedHubNode) => void;
  readonly openNodeSecurity?: (node: HostedHubNode) => unknown;
  readonly addDirectAccess?: (node: HostedHubNode) => unknown;
  readonly removeDirectAccess?: (node: HostedHubNode) => unknown;
  /** The machine access screen: pairing links, clients, reach, and Hub revocation. */
  readonly openAccess?: (node: HostedHubNode) => unknown;
  /** The selected node's security page (§13.1.1), from its page in the Machines sheet. */
  readonly openSecurityPage?: (node: HostedHubNode) => unknown;
}

/** Linked direct access as the rows show it (`hostedHub/linkedDirectAccessState.ts`). */
export interface HubNodeDirectAccess {
  /** Hub environment ids with a link. */
  readonly linked: Readonly<Record<string, true>>;
  readonly linking: Readonly<Record<string, true>>;
  /** Machines whose latest attempt took a direct route. */
  readonly directRoute: Readonly<Record<string, string>>;
  readonly notice: Readonly<Record<string, string>>;
}

export interface HubNodeRowModel {
  readonly canEditIcon?: boolean;
  readonly environmentId: HostedHubNode["environmentId"];
  readonly platformOs?: string;
  readonly nodeId: string;
  readonly rename?: (() => void) | undefined;
  /** "Add direct access" or "Remove direct access", when either applies. */
  readonly directAccess?: { readonly label: string; readonly onPress: () => void } | undefined;
  readonly access?: (() => void) | undefined;
  readonly label: string;
  /** Bounded presence/role summary. Never an id, token, ticket, or raw error. */
  readonly detail: string;
  /**
   * The selected node's failing part of the way, when it is not the node being offline (which
   * `detail` says): "Can't reach the Hub (DNS)", "Studio did not accept this device".
   */
  readonly routeNotice: string | null;
  /** Why the node just dropped, when it reported a long freeze (`describeHostFreeze`). */
  readonly freezeNotice: string | null;
  readonly transportLabel: "Hub relay" | "Direct";
  readonly tone: HostedStatusTone;
  readonly selected: boolean;
  readonly disabled: boolean;
  /** `undefined` whenever the row must not be tappable — never a broken handler. */
  readonly onPress: (() => void) | undefined;
  /** The selected node's security page; undefined for every other node. */
  readonly openSecurity: (() => void) | undefined;
  /** What the Machines sheet's list row and the node's own page show. */
  readonly facts: HubMachineFacts;
}

export type HubNodeSectionKind = "unavailable" | "signed-out" | "busy" | "ready";

export interface HubNodeSectionModel {
  readonly kind: HubNodeSectionKind;
  /** From `deriveHostedConnectionStatusIndicator` — never hand-written. */
  readonly statusLabel: string;
  /**
   * Null when there is nothing to say: no node is selected, and the account and
   * its machine list are current. Each machine's row says how that one is.
   */
  readonly statusTone: HostedStatusTone | null;
  /** The full bounded status text, used as the pill's accessible name. */
  readonly statusText: string;
  readonly rows: ReadonlyArray<HubNodeRowModel>;
  readonly empty: { readonly title: string; readonly detail: string } | null;
  readonly signIn: (() => void) | undefined;
  readonly refresh: (() => void) | undefined;
  readonly allNodes: (() => void) | undefined;
  readonly retry: (() => void) | undefined;
}

/**
 * The controller's own fail-closed selection guard, mirrored so a row that
 * `selectNode` would silently drop is never presented as tappable
 * (`authorization/state.ts` `selectNode`: directory ready, browser current,
 * not revoked). `revokedAt` is compared against `null` rather than tested for
 * truthiness so an epoch-zero revocation still disables the row.
 */
export function canSelectHubNode(state: HostedHubState, node: HostedHubNode): boolean {
  return (
    state.accountStatus === "authenticated" &&
    state.directoryStatus === "ready" &&
    state.browserStatus === "current" &&
    node.revokedAt === null
  );
}

export const HUB_MACHINE_BLOCKERS = [
  "revoked",
  "not-verified",
  "identity-changed",
  "verification-unavailable",
  "list-not-current",
] as const;

/** Why the machine cannot be used now, or null. An offline one can: it connects once it is back. */
export function hubMachineBlocker(
  state: HostedHubState,
  node: HostedHubNode,
  trust: WorkspaceNativeTrustState | undefined,
): { readonly code: (typeof HUB_MACHINE_BLOCKERS)[number]; readonly message: string } | null {
  if (node.revokedAt !== null) {
    return { code: "revoked", message: `${node.label} was revoked from your Hub.` };
  }
  switch (trust) {
    case "unverified":
      return { code: "not-verified", message: `Verify ${node.label} before you use it.` };
    case "identity-conflict":
      return {
        code: "identity-changed",
        message: `${node.label} presents a different identity. Verify it before you use it.`,
      };
    case "unknown":
      return {
        code: "verification-unavailable",
        message: "This phone cannot read what it verified about this machine.",
      };
  }
  return canSelectHubNode(state, node)
    ? null
    : { code: "list-not-current", message: "Waiting for the current list of machines." };
}

function rowDetail(node: HostedHubNode, nowMs: number | undefined): string {
  const role = ROLE_LABELS[node.effectiveRole];
  if (node.revokedAt !== null) return `Revoked · ${role}`;
  if (node.presence.online) return `Online · ${role}`;
  const since =
    nowMs === undefined ? null : describeOfflineSince(node.presence.lastHeartbeatAt, { nowMs });
  return `${since === null ? "Offline" : `Offline ${since}`} · ${role}`;
}

function rowTone(node: HostedHubNode): HostedStatusTone {
  if (node.revokedAt !== null) return REVOKED_TONE;
  return node.presence.online ? ONLINE_TONE : OFFLINE_TONE;
}

export function deriveHubNodeSectionModel(input: {
  readonly state: HostedHubState;
  /** `useHostedModeAvailable()` — hosted config plus a usable hardware key. */
  readonly available: boolean;
  /**
   * `useMobileE2eeChannelStatus()` — §4.4's locked mode for the selected node's
   * channel. Required for the reason `HostedSignInViewInput` documents: §12.2's
   * legacy label is mandatory on every surface, and this is one of them.
   */
  readonly e2eeStatus: HostedE2eeChannelStatus;
  readonly nativeDeviceSecurityStatus?: HostedNativeDeviceSecurityStatus;
  /**
   * The settled presentation of the pair derived below (`settledHostedStatus`),
   * when the caller runs one. PRESENTATION ONLY: it never changes which status
   * this model derives, only which one is on screen, so a re-target cannot
   * strobe the chip through seven step labels. Absent — every existing caller
   * and every test — the derived pair is displayed directly.
   */
  readonly settledStatus?: SettledHostedStatus;
  readonly actions: HubNodeSectionActions;
  readonly onSignIn: () => void;
  readonly query?: string;
  readonly connections?: ReadonlyArray<MobileHostedConnectionState>;
  readonly trustByEnvironmentId?: ReadonlyMap<string, WorkspaceNativeTrustState>;
  readonly directAccess?: HubNodeDirectAccess;
  /** Each node's last noticeable freeze, from the config it sent on connecting, read at `nowMs`. */
  readonly hostFreeze?: {
    readonly lastEventLoopStall: (
      environmentId: HostedHubNode["environmentId"],
    ) => ServerEventLoopStall | undefined;
    readonly nowMs: number;
  };
}): HubNodeSectionModel {
  const { state, available, actions, onSignIn } = input;
  const statusInput = {
    browserStatus: state.browserStatus,
    sessionStatus: state.sessionStatus,
    selectionStatus: state.selectionStatus,
    transportStatus: state.transportStatus,
    e2eeStatus: input.e2eeStatus,
    nativeDeviceSecurityStatus: input.nativeDeviceSecurityStatus,
  };
  // Without a selected node no node's transport takes part: it is "idle" then,
  // however many machines are connected. What counts is the account.
  const accountText =
    state.selectedNode === null
      ? deriveHostedAccountStatusText({
          browserStatus: state.browserStatus,
          directoryStatus: state.directoryStatus,
          nativeDeviceSecurityStatus: input.nativeDeviceSecurityStatus,
        })
      : null;
  const statusText =
    accountText ?? input.settledStatus?.statusText ?? deriveHostedConnectionStatusText(statusInput);
  const indicator =
    accountText !== null
      ? HOSTED_CONNECTION_STATUS_INDICATORS[accountText]
      : (input.settledStatus?.indicator ?? deriveHostedConnectionStatusIndicator(statusInput));
  const base = {
    statusLabel: indicator.shortLabel,
    statusText,
    // Shared with every other hosted surface so a pill here can never contradict
    // the same state rendered on the sign-in or account screen.
    statusTone:
      state.selectedNode === null && accountText === null ? null : hostedStatusTone(indicator),
    rows: [] as ReadonlyArray<HubNodeRowModel>,
    signIn: undefined,
    refresh: undefined,
    allNodes: undefined,
    retry: undefined,
  } as const;

  if (!available || state.accountStatus === "unavailable") {
    return {
      ...base,
      kind: "unavailable",
      empty: {
        title: "Hub nodes unavailable",
        detail:
          "This build has no Hub configured, or this device has no hardware key for a Hub session. Pair a device directly to keep working.",
      },
    };
  }

  if (state.accountStatus === "signed-out" || state.accountStatus === "session-expired") {
    return {
      ...base,
      kind: "signed-out",
      empty: {
        title: state.accountStatus === "session-expired" ? "Hub session expired" : "Not signed in",
        detail: "Continue in your browser, then approve this device to reach your Hub nodes.",
      },
      signIn: onSignIn,
    };
  }

  if (state.accountStatus !== "authenticated") {
    return {
      ...base,
      kind: "busy",
      empty: {
        title: state.accountStatus === "signing-out" ? "Signing out" : "Signing in",
        detail: "Finish signing in and approving this device in your browser.",
      },
    };
  }

  const query = input.query?.trim().toLocaleLowerCase() ?? "";
  const rows = state.nodes
    .filter(
      (node) =>
        !query ||
        `${node.label} ${rowDetail(node, input.hostFreeze?.nowMs)}`
          .toLocaleLowerCase()
          .includes(query),
    )
    .map((node): HubNodeRowModel => {
      const trust = input.trustByEnvironmentId?.get(node.environmentId);
      const trusted =
        trust === undefined ||
        trust === "verified" ||
        trust === "account-trusted" ||
        trust === "not-required";
      const selectable = canSelectHubNode(state, node) && trusted;
      const canVerify = node.revokedAt === null && !trusted && actions.openNodeSecurity;
      const trustDetail =
        trust === "identity-conflict"
          ? "Identity changed"
          : trust === "unknown"
            ? "Verification unavailable"
            : trust === "unverified"
              ? "Not verified"
              : trust === "account-trusted"
                ? "Encrypted · Account trusted"
                : null;
      const connection = input.connections?.find(
        (current) => current.environmentId === node.environmentId && current.nodeId === node.id,
      );
      const direct = input.directAccess;
      const linked = direct?.linked[node.environmentId] === true;
      const linking = direct?.linking[node.environmentId] === true;
      const onDirectRoute = direct?.directRoute[node.environmentId] !== undefined;
      // Linking asks the machine over its relay channel, so it is offered only
      // while that channel is up and its session ready; removing works any time.
      const directAccess =
        linked && actions.removeDirectAccess
          ? {
              label: "Remove direct access",
              onPress: () => void actions.removeDirectAccess?.(node),
            }
          : !linked &&
              !linking &&
              trusted &&
              node.revokedAt === null &&
              connection?.transportStatus === "online" &&
              connection.sessionStatus === "ready" &&
              actions.addDirectAccess
            ? { label: "Add direct access", onPress: () => void actions.addDirectAccess?.(node) }
            : undefined;
      const directDetail = linking
        ? "Adding direct access…"
        : (direct?.notice[node.environmentId] ?? null);
      const selected = state.selectedNode?.id === node.id;
      const revoked = node.revokedAt !== null;
      const rename =
        state.directoryStatus === "ready" &&
        state.accountStatus === "authenticated" &&
        node.effectiveRole === "owner" &&
        !revoked &&
        actions.renameNode
          ? () => actions.renameNode?.(node)
          : undefined;
      const routeNotice =
        selected && !onDirectRoute && node.presence.online && !revoked
          ? diagnoseNodeRoute({
              nodeLabel: node.label,
              via: "hub",
              status: statusInput,
              presence: node.presence,
              revoked,
              outageFailure: connection?.outageFailure ?? null,
              nowMs: input.hostFreeze?.nowMs ?? 0,
            }).headline
          : null;
      const freezeNotice = input.hostFreeze
        ? describeHostFreeze(input.hostFreeze.lastEventLoopStall(node.environmentId), {
            nowMs: input.hostFreeze.nowMs,
          })
        : null;
      const openSecurity =
        selected && !revoked && actions.openSecurityPage
          ? () => void actions.openSecurityPage?.(node)
          : undefined;
      const facts: HubMachineFacts = {
        plane: "hub",
        label: node.label,
        role: ROLE_LABELS[node.effectiveRole],
        // The selected node shows its live connection; every other node its presence.
        tone:
          revoked || !node.presence.online
            ? "offline"
            : selected
              ? hostedMachineTone(indicator)
              : "connected",
        status: selected && !revoked ? indicator.shortLabel : rowTone(node).label,
        revoked,
        offline: !node.presence.online,
        offlineSince:
          input.hostFreeze === undefined
            ? null
            : describeOfflineSince(node.presence.lastHeartbeatAt, {
                nowMs: input.hostFreeze.nowMs,
              }),
        reach: onDirectRoute ? "Direct" : "Hub relay",
        trustDetail,
        directNotice: directDetail,
        routeNotice,
        freezeNotice,
        selected,
        primary: selectable ? "use" : canVerify ? "verify" : null,
        canRename: rename !== undefined,
        // Removing is offered only for a linked node, adding only for an unlinked one.
        directAccess: directAccess === undefined ? null : linked ? "remove" : "add",
        linked,
        canOpenAccess: actions.openAccess !== undefined,
        canOpenSecurity: openSecurity !== undefined,
      };
      return {
        facts,
        openSecurity,
        nodeId: node.id,
        environmentId: node.environmentId,
        platformOs: node.platformOs,
        canEditIcon:
          trusted &&
          node.revokedAt === null &&
          node.effectiveRole === "owner" &&
          state.accountStatus === "authenticated" &&
          state.selectedNode?.id === node.id &&
          resolveHostedRpcCapability({
            hosted: true,
            role: connection?.effectiveRole ?? null,
            fresh: state.directoryStatus === "ready" && connection?.transportStatus === "online",
            browserCurrent: state.browserStatus === "current",
            sessionReady: connection?.sessionStatus === "ready",
            method: WS_METHODS.serverUpdateSettings,
          }).allowed,

        rename,
        directAccess,
        access: actions.openAccess ? () => void actions.openAccess?.(node) : undefined,
        label: node.label,
        detail: [trustDetail, rowDetail(node, input.hostFreeze?.nowMs), directDetail]
          .filter((part): part is string => part !== null)
          .join(" · "),
        routeNotice,
        freezeNotice,
        transportLabel: onDirectRoute ? "Direct" : "Hub relay",
        // The selected node's row shows the live connection status; every other
        // row shows directory presence, which is all the directory knows.
        tone:
          state.selectedNode?.id === node.id && node.revokedAt === null
            ? (base.statusTone ?? rowTone(node))
            : rowTone(node),
        selected: state.selectedNode?.id === node.id,
        disabled: !selectable && !canVerify,
        onPress: selectable
          ? () => void actions.selectNode(node.id)
          : canVerify
            ? () => void actions.openNodeSecurity?.(node)
            : undefined,
      };
    });

  return {
    ...base,
    kind: "ready",
    rows,
    empty:
      rows.length === 0
        ? {
            title: query && state.nodes.length > 0 ? "No matching Hub nodes" : "No Hub nodes",
            detail:
              query && state.nodes.length > 0
                ? "Change the search to see other Hub nodes."
                : state.directoryStatus === "ready"
                  ? "Enroll a Ryco node with your Hub to reach it from anywhere."
                  : "Loading the node directory.",
          }
        : null,
    refresh: () => void actions.refreshDirectory(),
    allNodes: state.selectedNode ? () => void actions.returnToDirectory() : undefined,
    retry:
      state.selectedNode && state.transportStatus === "terminal-failure"
        ? () => void actions.retrySelectedNode()
        : undefined,
  };
}
