import type { EnvironmentConnectionState } from "@ryco/contracts";

import type { NodePresence } from "../nodes/types.js";

/**
 * Whether a node can be reached right now, from this client's connection to it
 * and what its directory says: a live or opening connection decides, else the
 * directory's presence. The node catalog and the app shell's reachability read
 * (which must not load the whole catalog) share this one rule.
 */
export function nodePresenceOf(input: {
  readonly connectionState: EnvironmentConnectionState;
  readonly online: boolean;
}): NodePresence {
  if (input.connectionState === "connected") return "online";
  if (input.connectionState === "connecting") return "connecting";
  return input.online ? "online" : "offline";
}
