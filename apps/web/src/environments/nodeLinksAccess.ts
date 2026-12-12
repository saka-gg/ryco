import {
  awaitSavedEnvironmentConfig,
  type EnvironmentConnection,
} from "@ryco/client-runtime/connection";
import type { NodeLinksApi } from "@ryco/client-runtime/nodeLinks";
import type { EnvironmentId, ExecutionEnvironmentDescriptor } from "@ryco/contracts";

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
import { readNodeDescriptor } from "./nodeIdentity";
import { getPrimaryKnownEnvironment } from "./primary";
import { getSavedEnvironmentRecord, readEnvironmentConnection } from "./runtime";

/**
 * The web side of linked nodes: each node's own id and link support, the Hub's ids for the
 * nodes and the Hub registration, the link calls over each node's own connection, and the
 * addresses this app reaches a node by. Loaded with Settings → Linked nodes only.
 */

/** The current session's peer identity. A remembered Hub route alone cannot identify a peer. */
export function readNodeOwnFacts(key: EnvironmentId): {
  readonly environmentId: EnvironmentId;
  readonly nodeLinks: boolean;
} | null {
  const environment = readNodeDescriptor(key);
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
function heldLinkCalls(held: AcquiredNode, current: () => EnvironmentConnection): NodeLinksApi {
  const call = <T>(run: (api: Required<NodeLinksApi>) => Promise<T>) =>
    held.withLease(async () => run(current().client.nodeLinks));
  return {
    list: () => call((api) => api.list()),
    prepareOutbound: (input) => call((api) => api.prepareOutbound(input)),
    prepareInbound: (input) => call((api) => api.prepareInbound(input)),
    addOutbound: (input) => call((api) => api.addOutbound(input)),
    updateOutbound: (input) => call((api) => api.updateOutbound(input)),
    remove: (input) => call((api) => api.remove(input)),
  };
}

/** A node held for link changes; release it when done. */
export interface HeldLinkNode {
  readonly environmentId: EnvironmentId;
  readonly api: NodeLinksApi;
  readonly release: () => void;
}

/** A cold node's shell may arrive first. Share the config stream and its bounded fallback. */
async function heldNodeDescriptor(
  current: () => EnvironmentConnection,
  signal?: AbortSignal,
): Promise<ExecutionEnvironmentDescriptor> {
  const connection = current();
  const descriptor = connection.config.readNodeDescriptor();
  if (descriptor) return descriptor;
  const stops: Array<() => void> = [];
  const snapshot = new Promise<ExecutionEnvironmentDescriptor>((resolve, reject) => {
    const abort = () => reject(new Error("Stopped waiting for the device to connect."));
    signal?.addEventListener("abort", abort);
    stops.push(() => signal?.removeEventListener("abort", abort));
    stops.push(
      connection.config.subscribe(() => {
        const node = connection.config.readNodeDescriptor();
        if (node) resolve(node);
      }),
    );
    stops.push(
      connection.sessionReadiness.subscribe(() => {
        if (!connection.sessionReadiness.read()) abort();
      }),
    );
  });
  try {
    return await awaitSavedEnvironmentConfig({
      snapshot,
      readConfig: async () => (await current().client.server.getConfig()).environment,
    });
  } finally {
    for (const stop of stops) stop();
  }
}

/**
 * Holds the node (its connection and, through the Hub, its mutation lease) for link changes.
 * The peer id and all calls stay bound to the socket that supplied it.
 */
export async function holdNodeForLinks(
  key: EnvironmentId,
  signal?: AbortSignal,
): Promise<HeldLinkNode> {
  const held = await acquireNode(key, signal ? { signal } : undefined);
  const shell = readEnvironmentConnection(key)?.shellSnapshotReadiness.read();
  const current = (own?: EnvironmentId) => {
    signal?.throwIfAborted();
    const connection = readEnvironmentConnection(key);
    if (
      !shell ||
      !held.isCurrent() ||
      !connection?.sessionReadiness.read() ||
      connection.shellSnapshotReadiness.read() !== shell
    ) {
      throw new Error("This device is not connected.");
    }
    if (own !== undefined) {
      const live = connection.config.readNodeDescriptor();
      if (
        (connection.knownEnvironment.source !== "hub-hosted" && own !== key) ||
        (live && (live.environmentId !== own || live.capabilities.nodeLinks !== true))
      ) {
        throw new Error("This device changed its identity or link support.");
      }
    }
    return connection;
  };
  try {
    const descriptor = await heldNodeDescriptor(current, signal);
    current(descriptor.environmentId);
    if (descriptor.capabilities.nodeLinks !== true)
      throw new Error("Update Ryco on this device to link nodes.");
    return {
      environmentId: descriptor.environmentId,
      api: heldLinkCalls(held, () => current(descriptor.environmentId)),
      release: held.release,
    };
  } catch (error) {
    held.release();
    throw error;
  }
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
