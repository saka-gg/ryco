import {
  deriveHostedConnectionStatusIndicator,
  deriveHostedConnectionStatusText,
  hostedHubStore,
  retainHostedDirectoryPresenceDemand,
  type HostedHubNode,
} from "@ryco/client-runtime/authorization";
import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import type { WorkspaceNativeTrustState } from "@ryco/client-runtime/state/workspace";

import { every, subscribeAll } from "../../bridge/source.ts";
import { mobileHostedConnectionsStore } from "../../connection/hostedConnectionCoordinator.ts";
import {
  getMobileNativeDeviceSecurityStatus,
  getMobileNativeE2eeEnrollmentState,
  subscribeMobileNativeE2eeEnrollment,
} from "../../hostedHub/e2eeEnrollment.ts";
import { mobileLinkedDirectAccessStore } from "../../hostedHub/linkedDirectAccessState.ts";
import { resolveCurrentNodeTrust } from "../../hostedHub/nodeTrust.ts";
import { subscribeHubLaunchState } from "../../hostedHub/retainedSessionAccess.ts";
import {
  isMobileHostedModeAvailable,
  subscribeMobileHostedModeAvailability,
} from "../../hostedHub/runtimeAvailability.ts";
import type { PhoneCore } from "../../runtime.ts";
import { resolveMachineKind } from "../chats/model/machineKindModel.ts";
import {
  factRow,
  iconLabel,
  importLabel,
  machineTexts,
  NOTICE_CLOCK_MS,
} from "../connection/machines.ts";
import { hubNodePlatformLabel } from "../connection/model/machineAccessModel.ts";
import { machineSettingsSummary } from "../connection/model/machineSettingsModel.ts";
import { machineDetail, machineListRow } from "../connection/model/machinesSheetModel.ts";
import {
  channelStatus,
  CONTINUE_IN_BROWSER,
  isCheckingSavedSignIn,
  NOT_REACHED,
  readHubState,
} from "./hubSession.ts";
import { subscribeChannelSessions } from "./lazy.ts";
import { readRevocation } from "./machineRevoke.ts";
import { resolveExactNodeRoute } from "./model/exactNodeRouteModel.ts";
import {
  deriveHubNodeSectionModel,
  hubMachineBlocker,
  type HubNodeRowModel,
  type HubNodeSectionActions,
} from "./model/hubMachinesModel.ts";
import {
  createSettledHostedStatusTracker,
  hostedSelectionKey,
  type SettledHostedStatusTracker,
} from "./model/settledHostedStatus.ts";

export interface HubMachineReference {
  readonly nodeId: string;
  readonly environmentId: string;
}

/**
 * What this app can do with a machine, for the shared model to offer or not.
 * The commands run it. Managing who may use a Hub machine is not here yet.
 */
const OFFERED: HubNodeSectionActions = {
  selectNode: () => undefined,
  returnToDirectory: () => undefined,
  refreshDirectory: () => undefined,
  retrySelectedNode: () => undefined,
  renameNode: () => undefined,
  openNodeSecurity: () => undefined,
  openSecurityPage: () => undefined,
  addDirectAccess: () => undefined,
  removeDirectAccess: () => undefined,
};

const WORDS = {
  leave: "All nodes",
  refresh: "Refresh",
  retry: "Retry",
  notLeft: "Could not leave the machine",
  notRefreshed: "Not refreshed",
  notConnected: "Could not connect",
  notReached: NOT_REACHED,
};

type Trust = ReadonlyMap<string, WorkspaceNativeTrustState>;

function statusOf(state: ReturnType<typeof readHubState>) {
  const input = {
    browserStatus: state.browserStatus,
    sessionStatus: state.sessionStatus,
    selectionStatus: state.selectionStatus,
    transportStatus: state.transportStatus,
    e2eeStatus: channelStatus(state.selectedNode?.environmentId ?? null),
    nativeDeviceSecurityStatus: getMobileNativeDeviceSecurityStatus(),
  };
  return {
    indicator: deriveHostedConnectionStatusIndicator(input),
    statusText: deriveHostedConnectionStatusText(input),
  };
}

function readSection(trust: Trust, tracker: SettledHostedStatusTracker | null) {
  const state = readHubState();
  const configs = getEnvironmentServerConfigsSnapshot();
  const current = statusOf(state);
  tracker?.update({ ...current, selectionKey: hostedSelectionKey(state.selectedNode) });
  const model = deriveHubNodeSectionModel({
    state,
    available: isMobileHostedModeAvailable(),
    connections: mobileHostedConnectionsStore.getState().selectedNodes,
    e2eeStatus: channelStatus(state.selectedNode?.environmentId ?? null),
    nativeDeviceSecurityStatus: getMobileNativeDeviceSecurityStatus(),
    settledStatus: tracker?.read() ?? current,
    trustByEnvironmentId: trust,
    directAccess: mobileLinkedDirectAccessStore.getState(),
    hostFreeze: {
      lastEventLoopStall: (environmentId) => configs.get(environmentId)?.lastEventLoopStall,
      nowMs: Date.now(),
    },
    actions: OFFERED,
    onSignIn: () => undefined,
  });
  return { state, model, configs };
}

type Section = ReturnType<typeof readSection>;

/** A machine in the list and in the directory; both ids must match. */
function findMachine(section: Section, reference: HubMachineReference) {
  const target = resolveExactNodeRoute(reference, section.state.nodes);
  const row = section.model.rows.find((candidate) => candidate.nodeId === target?.nodeId);
  return target === null || row === undefined ? null : { node: target.node, row };
}

function describe(section: Section, trust: Trust, { row, node }: Found) {
  const config = section.configs.get(row.environmentId) ?? null;
  return {
    config,
    label: row.label,
    kind: resolveMachineKind({
      label: row.label,
      config,
      descriptor: null,
      catalogKind: null,
      platformOs: row.platformOs,
    }),
    blocker: hubMachineBlocker(section.state, node, trust.get(row.environmentId)),
  };
}

type Found = NonNullable<ReturnType<typeof findMachine>>;

function machineRow(section: Section, trust: Trust, found: Found) {
  const { row, node } = found;
  const { config: _config, ...described } = describe(section, trust, found);
  return {
    id: row.nodeId,
    environmentId: row.environmentId,
    ...described,
    ...machineListRow(row.facts),
    selected: row.selected,
    online: node.presence.online && node.revokedAt === null,
    trust: trust.get(row.environmentId) ?? null,
  };
}

function machinePage(section: Section, trust: Trust, found: Found) {
  const { row, node } = found;
  const { config, ...described } = describe(section, trust, found);
  const iconEditable = row.canEditIcon === true;
  const {
    connection,
    security,
    accessFooter: _accessFooter,
    forget: _forget,
    ...page
  } = machineDetail(row.facts, { iconEditable });
  const summary = machineSettingsSummary(config, machineTexts.read());
  const icon = config?.settings.environmentIcon ?? null;
  return {
    ...page,
    ...described,
    // The page says what blocks it by itself.
    notices: page.notices.filter((notice) => notice !== described.blocker?.message),
    connection: connection.map(factRow),
    securityEnabled: security,
    enrollment: {
      title: "Hub",
      idLabel: "Node ID",
      platform: hubNodePlatformLabel(node),
      copyLabel: "Copy ID",
      ...readRevocation(node),
    },
    providersSummary: summary.providers,
    agentsSummary: summary.agents,
    systemSummary: summary.system,
    importLabel: importLabel(),
    settingsFooter:
      node.effectiveRole !== "owner"
        ? "Connect as the node owner to change this."
        : iconEditable
          ? null
          : "Reconnect to change this.",
    icon,
    iconLabel: iconLabel(icon),
    iconEditable,
  };
}

function machinesPhase({ state, model }: Section) {
  if (isCheckingSavedSignIn(state)) return "starting" as const;
  // The shared model does not tell a Hub that is away from a phone that cannot sign in.
  if (state.accountStatus === "unavailable" && isMobileHostedModeAvailable()) {
    return "unreachable" as const;
  }
  return model.kind;
}

/** What stands in place of the rows, with the one thing the person can do about it. */
function emptyMachines({ model }: Section, phase: ReturnType<typeof machinesPhase>) {
  switch (phase) {
    case "starting":
      return {
        title: "Connecting to your Hub",
        message: "Checking this device's sign-in.",
        action: null,
      };
    case "unreachable":
      return {
        title: "Hub unavailable",
        message: "Ryco could not reach your Hub. Check your connection and try again.",
        action: { id: "retry" as const, label: "Try again" },
      };
    default:
      if (model.empty === null) return null;
      return {
        title: model.empty.title,
        message: model.empty.detail,
        action:
          phase === "signed-out" ? { id: "sign-in" as const, label: CONTINUE_IN_BROWSER } : null,
      };
  }
}

/** The Hub's machines as rows and pages. Each subscriber's status settles on its own. */
export function hubMachinesSource(core: PhoneCore) {
  const tracker = createSettledHostedStatusTracker();
  const trust = core.hub.trust.read;
  return {
    machines: () => {
      const section = readSection(trust(), tracker);
      const { model } = section;
      const phase = machinesPhase(section);
      const ready = phase === "ready";
      return {
        state: {
          phase,
          title: "Hub nodes",
          status:
            ready && model.statusTone !== null
              ? { ...model.statusTone, text: model.statusText }
              : null,
          loading: isDirectoryPending(),
          empty: emptyMachines(section, phase),
          canRefresh: ready,
          canLeave: ready && model.allNodes !== undefined,
          canRetry: ready && model.retry !== undefined,
          words: WORDS,
        },
        rows: model.rows.flatMap((row) => {
          const found = findMachine(section, row);
          return found === null ? [] : [machineRow(section, trust(), found)];
        }),
      };
    },
    machine: (reference: HubMachineReference) => {
      const section = readSection(trust(), tracker);
      const found = findMachine(section, reference);
      return {
        loading: found === null && isDirectoryPending(),
        page: found === null ? null : machinePage(section, trust(), found),
      };
    },
    subscribe: (listener: () => void): (() => void) => {
      const releasePresence = retainHostedDirectoryPresenceDemand();
      const stop = subscribeAll(
        [
          core.hub.trust.subscribe,
          (changed) => hostedHubStore.subscribe(changed),
          (changed) => mobileHostedConnectionsStore.subscribe(changed),
          (changed) => mobileLinkedDirectAccessStore.subscribe(changed),
          subscribeHubLaunchState,
          subscribeMobileHostedModeAvailability,
          subscribeMobileNativeE2eeEnrollment,
          subscribeChannelSessions,
          subscribeEnvironmentServerConfigs,
          machineTexts.subscribe,
          tracker.subscribe,
          every(NOTICE_CLOCK_MS),
        ],
        listener,
      );
      return () => {
        stop();
        tracker.dispose();
        releasePresence();
      };
    },
  };
}

/** Whether a machine the directory does not list may still turn up. */
export function isDirectoryPending(): boolean {
  const state = readHubState();
  return (
    isCheckingSavedSignIn(state) ||
    (state.accountStatus === "authenticated" &&
      (state.directoryStatus === "idle" || state.directoryStatus === "loading"))
  );
}

/** Whether this phone knows how far it trusts a node. Nothing is said about one before that. */
function isTrustSettled(trust: Trust, node: { readonly environmentId: string }): boolean {
  const known = trust.get(node.environmentId);
  // Securing the account can still make an unverified node usable.
  const enrolling = getMobileNativeE2eeEnrollmentState().status === "securing";
  return known !== undefined && !(enrolling && known === "unverified");
}

/**
 * Whether it is still open how far this phone trusts a machine, which is no word against it. Until
 * the Hub has answered, `retained` says whether the saved sign-in still opens what was saved.
 */
export function isMachineTrustPending(
  trust: Trust,
  environmentId: string,
  retained: boolean,
): boolean {
  if (trust.get(environmentId) === "identity-conflict") return false;
  if (readHubState().accountStatus !== "authenticated") return retained;
  return (
    !isTrustSettled(trust, { environmentId }) ||
    (trust.get(environmentId) === "unverified" &&
      getMobileNativeE2eeEnrollmentState().status === "retrying")
  );
}

/** The nodes of the account that is signed in whose trust this phone knows. */
export function settledHubNodes(trust: Trust): ReadonlyArray<HostedHubNode> {
  const { accountStatus, nodes } = readHubState();
  if (accountStatus !== "authenticated") return [];
  return nodes.filter((node) => isTrustSettled(trust, node));
}

/**
 * Whether the Hub still owes a machine this phone could work on: its directory
 * is on its way, or how far a listed machine is trusted is not known yet.
 */
export function isAwaitingHubMachines(trust: Trust): boolean {
  const state = readHubState();
  // A phone without a network, or whose last check failed for good, asks nobody.
  const stopped =
    state.browserStatus === "offline" ||
    (state.browserStatus === "stale" && state.accessRecoveryPending !== true);
  if (stopped && state.nodes.length === 0) return false;
  if (isDirectoryPending()) return true;
  return (
    state.accountStatus === "authenticated" &&
    state.nodes.some((node) => node.revokedAt === null && !isTrustSettled(trust, node))
  );
}

/**
 * What the machine offers at this moment, its trust looked up anew: the page
 * the person tapped may be a moment old. Null when the Hub does not list it.
 */
export async function readHubMachine(reference: HubMachineReference): Promise<{
  readonly row: HubNodeRowModel;
  readonly page: ReturnType<typeof machinePage>;
} | null> {
  const target = resolveExactNodeRoute(reference, hostedHubStore.getState().nodes);
  if (target === null) return null;
  const trust = await resolveCurrentNodeTrust([target]);
  const section = readSection(trust, null);
  const found = findMachine(section, reference);
  return found === null ? null : { row: found.row, page: machinePage(section, trust, found) };
}
