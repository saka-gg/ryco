import { NODE_BROWSER_WS_METHODS } from "@ryco/contracts/node-browser";
import type { RelayEffectiveRole } from "@ryco/contracts/relay";
import { hostedRoleAllows } from "@ryco/shared/rpcAccessPolicy";

/**
 * Which browser the Browser panel shows: the desktop app's own tabs
 * (`native`), tabs that run on the node and stream here (`node`), or a
 * sandboxed frame (`iframe`).
 */
export type BrowserMode = "native" | "node" | "iframe";

/** Where the desktop app opens pages for a remote environment: on the node or on this computer. */
export type BrowserSide = "node" | "computer";

export interface BrowserModeInput {
  /** The desktop app's own browser is there. */
  readonly nativeBrowser: boolean;
  /** The environment is the desktop app's own backend, whose localhost is this computer. */
  readonly ownBackend: boolean;
  /** The node advertises `nodeBrowser.available`. */
  readonly nodeBrowserAvailable: boolean;
  /** This client's role on the node, in the Hub's terms. */
  readonly role: RelayEffectiveRole | null;
  /** The connection can open the frame socket: a direct one. Hub relays cannot (yet). */
  readonly frameSocket: boolean;
  readonly side: BrowserSide;
}

/**
 * The panel's browser, and whether to offer the choice between the node and
 * this computer. Node tabs need a node that runs them, a role that may drive
 * them (operators: viewers never see them) and a direct connection. The
 * desktop app keeps its own tabs for its own backend; for a remote one it
 * offers both and starts on the node, where `localhost` is the project's.
 */
export function resolveBrowserMode(input: BrowserModeInput): {
  readonly mode: BrowserMode;
  readonly choice: boolean;
} {
  const nodeTabs =
    input.nodeBrowserAvailable &&
    input.frameSocket &&
    hostedRoleAllows(input.role, NODE_BROWSER_WS_METHODS.input);
  if (input.nativeBrowser && (input.ownBackend || !nodeTabs)) {
    return { mode: "native", choice: false };
  }
  if (input.nativeBrowser) {
    return { mode: input.side === "computer" ? "native" : "node", choice: true };
  }
  return { mode: nodeTabs ? "node" : "iframe", choice: false };
}

/**
 * Where a page on one of the node's own ports (a thread's dev server) opens: through a port
 * forward to this computer, in the Browser panel's tab kind whose `localhost` is the node, else
 * outside Ryco.
 *
 * - `forward`: the desktop app forwards the node's port to this computer
 *   (`resolvePreviewForwarding` is `forward`) and opens the page on the forward: in its own tabs
 *   when the workspace has a Browser panel, else in the system browser. The page loads as if it
 *   ran here.
 * - `node`: the node's tabs, whose `localhost` is always the node.
 * - `native`: the desktop app's own tabs, only for its own backend.
 * - `frame`: the panel's frame, only when this client's `localhost` is the node's.
 * - `external`: the system browser. For a remote node that only reaches the port when it is
 *   forwarded, so the caller says so.
 */
export type NodePortPageTarget = "forward" | "node" | "native" | "frame" | "external";

export function resolveNodePortPageTarget(input: {
  /** The panel's browser for the environment, resolved with `side: "node"`. */
  readonly mode: BrowserMode;
  /** The desktop app's port forwarding for the environment (`resolvePreviewForwarding`). */
  readonly forwarding: PreviewForwarding | null;
  /** The workspace can show its Browser panel (a project, off the phone tier). */
  readonly panel: boolean;
  readonly ownBackend: boolean;
  /** This client's `localhost` is the node's: it reaches the node over loopback. */
  readonly nodeIsThisComputer: boolean;
}): NodePortPageTarget {
  // Before the node's tabs and the frame: a saved route over loopback (an SSH environment) is
  // not this computer's `localhost`, and the forward finds out which machine it is.
  if (input.forwarding === "forward" && !input.ownBackend) return "forward";
  if (!input.panel) return "external";
  switch (input.mode) {
    case "node":
      return "node";
    case "native":
      return input.ownBackend ? "native" : "external";
    case "iframe":
      return input.nodeIsThisComputer ? "frame" : "external";
  }
}

/**
 * Whether the desktop app's own tabs show a remote environment's localhost (`forward`), through
 * port forwards it opens on the node's preview tunnel (`@ryco/shared/previewTunnel`):
 * - `null`: nothing to decide. No desktop forwarding, or the environment is the desktop's own
 *   backend, whose localhost is this computer's anyway.
 * - `unsupported`: the node predates the tunnel, or the connection cannot carry it (a Hub
 *   relay carries RPC only). Localhost in these tabs is this computer's.
 * - `off`: the node's owner turned forwarding off (`previewPortForwarding`).
 */
export type PreviewForwarding = "forward" | "off" | "unsupported";

export interface PreviewForwardingInput {
  /** The desktop shell can forward ports (`desktopBridge.previewForward`). */
  readonly desktopForwarding: boolean;
  readonly ownBackend: boolean;
  /** The node serves the tunnel (`ServerConfig.previewTunnel`). */
  readonly nodeTunnel: boolean;
  /** The node's `previewPortForwarding`. */
  readonly nodeAllows: boolean;
  /** The connection mints tunnel URLs (`WsRpcClient.previewTunnel`): a direct one. */
  readonly directConnection: boolean;
}

export function resolvePreviewForwarding(input: PreviewForwardingInput): PreviewForwarding | null {
  if (!input.desktopForwarding || input.ownBackend) return null;
  if (!input.nodeTunnel || !input.directConnection) return "unsupported";
  return input.nodeAllows ? "forward" : "off";
}
