import { getPresentationTier } from "../lib/presentationTier";
import { navigateHub, navigateHubPathname } from "./hubRoutes";

/**
 * A node whose details the Hub's home opens next (a device's Access tab in settings links to it). Kept in memory, never in the address: hosted addresses name no node.
 */
let pendingNodeId: string | null = null;

/** Opens the page with the account's devices, with this node's details shown. */
export function openHubNodeDetail(nodeId: string): void {
  pendingNodeId = nodeId;
  if (getPresentationTier() === "phone") navigateHub({ kind: "nodes" });
  else navigateHubPathname("/");
}

/** The node that page should open, read without taking it (render may run twice). */
export function peekHubNodeDetailRequest(): string | null {
  return pendingNodeId;
}

export function clearHubNodeDetailRequest(): void {
  pendingNodeId = null;
}
