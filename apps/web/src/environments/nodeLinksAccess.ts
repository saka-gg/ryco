import type { NodeLinksApi } from "@ryco/client-runtime/nodeLinks";
import type { EnvironmentId } from "@ryco/contracts";

import {
  hubLinkRegistrar,
  hubNodeLinkFailure,
  NO_HUB,
  type HubLinkRegistrar,
  type NodeHubFacts,
} from "../components/settings/LinkedNodesSettings.logic";
import { isElectron, isHostedHubMode } from "../env";
import { hostedHubApi } from "../hostedHub/api";
import { hostedHubStore } from "../hostedHub/state";
import { readDesktopWorkspaceState } from "../platform/desktopWorkspace";
import { acquireNode, type AcquiredNode } from "./acquireNode";
import { readNodeServerConfig } from "./nodeServerConfig";
import { getPrimaryKnownEnvironment } from "./primary";
import { getSavedEnvironmentRecord, readEnvironmentConnection } from "./runtime";

/**
 * The web side of linked nodes: each node's own id and link support, the Hub's ids for the
 * nodes and the Hub registration, the link calls over each node's own connection, and the
 * addresses this app reaches a node by. Loaded with Settings → Linked nodes only.
 */

/** The node's own descriptor facts, from its last known server config; null until it reports one. */
export function readNodeOwnFacts(key: EnvironmentId): {
  readonly environmentId: EnvironmentId;
  readonly nodeLinks: boolean;
} | null {
  const environment = readNodeServerConfig(key)?.environment;
  if (!environment) return null;
  return {
    environmentId: environment.environmentId,
    nodeLinks: environment.capabilities.nodeLinks === true,
  };
}

/**
 * The Hub's ids for this app's nodes, from the same sources the node catalog keys Hub machines
 * by: hosted, every node; on Desktop, the machines Desktop main lists and this device's alias.
 */
export function readNodeHubFacts(): NodeHubFacts {
  if (isHostedHubMode()) return { ...NO_HUB, hosted: true };
  const desktop = isElectron ? readDesktopWorkspaceState() : null;
  if (desktop === null || desktop.status !== "ready") return NO_HUB;
  return {
    hosted: false,
    desktopMachineIds: new Set(desktop.machines.map((machine) => machine.environmentId)),
    localHubEnvironmentId: desktop.localEnvironmentId,
  };
}

/**
 * The `registerWithHub` a link is made with now: the hosted Hub API's while this browser is
 * signed in to the Hub; on Desktop, main's (`createHubNodeLink`) while Desktop is signed in to
 * its Hub, which the workspace state main pushes says (`status: "ready"`).
 */
export function readHubLinkRegistrar(): HubLinkRegistrar | undefined {
  const hosted = isHostedHubMode();
  const desktopBridge = !hosted && isElectron ? globalThis.window?.desktopBridge : undefined;
  return hubLinkRegistrar({
    hosted,
    signedIn: hosted && hostedHubStore.getState().accountStatus === "authenticated",
    createNodeLink: (link) =>
      hostedHubApi.createNodeLink(link).catch((error: unknown) => {
        throw hubNodeLinkFailure(error);
      }),
    desktop: desktopBridge
      ? {
          signedIn: readDesktopWorkspaceState().status === "ready",
          createHubNodeLink: desktopBridge.createHubNodeLink,
        }
      : null,
  });
}

function linkCallsOf(key: EnvironmentId): Required<NodeLinksApi> {
  const client = readEnvironmentConnection(key)?.client;
  if (!client) throw new Error("This device is not connected.");
  return client.nodeLinks;
}

/** A node's link list over its current connection (a read: no hold, no lease). */
export async function listNodeLinks(key: EnvironmentId) {
  return linkCallsOf(key).list();
}

/** The link calls of a held node, each sent only while the hold's connection and lease are current. */
function heldLinkCalls(held: AcquiredNode): NodeLinksApi {
  const calls = () => linkCallsOf(held.environmentId);
  return {
    list: () => held.withLease(() => calls().list()),
    prepareOutbound: (input) => held.withLease(() => calls().prepareOutbound(input)),
    prepareInbound: (input) => held.withLease(() => calls().prepareInbound(input)),
    addOutbound: (input) => held.withLease(() => calls().addOutbound(input)),
    updateOutbound: (input) => held.withLease(() => calls().updateOutbound(input)),
    remove: (input) => held.withLease(() => calls().remove(input)),
  };
}

/** A node held for link changes; release it when done. */
export interface HeldLinkNode {
  readonly api: NodeLinksApi;
  readonly release: () => void;
}

/**
 * Holds the node (its connection and, through the Hub, its mutation lease) for link changes.
 * Fails within the acquisition's budget with a message that names the problem.
 */
export async function holdNodeForLinks(
  key: EnvironmentId,
  signal?: AbortSignal,
): Promise<HeldLinkNode> {
  const held = await acquireNode(key, signal ? { signal } : undefined);
  return { api: heldLinkCalls(held), release: held.release };
}

/** Runs one link change on a held node and releases it. */
export async function withNodeLinks<A>(
  key: EnvironmentId,
  change: (api: NodeLinksApi) => Promise<A>,
): Promise<A> {
  const held = await holdNodeForLinks(key);
  try {
    return await change(held.api);
  } finally {
    held.release();
  }
}

/**
 * The direct addresses this app reaches the node by: a saved environment's, or the primary's
 * (outside hosted mode). Hub-relayed nodes have none.
 */
export function readNodeAddresses(
  key: EnvironmentId,
): ReadonlyArray<{ readonly httpBaseUrl: string; readonly wsBaseUrl: string }> {
  const saved = getSavedEnvironmentRecord(key);
  if (saved) return [{ httpBaseUrl: saved.httpBaseUrl, wsBaseUrl: saved.wsBaseUrl }];
  if (isHostedHubMode()) return [];
  const primary = getPrimaryKnownEnvironment();
  if (primary?.environmentId === key) return [primary.target];
  return [];
}
