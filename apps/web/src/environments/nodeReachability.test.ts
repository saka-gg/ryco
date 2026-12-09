import { EnvironmentId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { offlineEnvironmentIdsOf, unreachableNodeMessage } from "./nodeReachability";

const ONLINE = EnvironmentId.make("env-online");
const OFFLINE = EnvironmentId.make("env-offline");
const CONNECTING = EnvironmentId.make("env-connecting");

const NODES = [
  { environmentId: ONLINE, label: "Laptop", presence: "online" },
  { environmentId: OFFLINE, label: "Mac mini", presence: "offline" },
  { environmentId: CONNECTING, label: "Server", presence: "connecting" },
] as const;

describe("nodeReachability", () => {
  it("lists only the nodes the catalog reports offline", () => {
    expect([...offlineEnvironmentIdsOf(NODES)]).toEqual([OFFLINE]);
  });

  it("names an offline node instead of its environment id", () => {
    const message = unreachableNodeMessage(OFFLINE, NODES);
    expect(message).toContain("Mac mini is offline");
    expect(message).not.toContain(OFFLINE);
  });

  it("asks to wait for a node that is still connecting", () => {
    expect(unreachableNodeMessage(CONNECTING, NODES)).toBe(
      "Server is not connected yet. Try again in a moment.",
    );
  });

  it("falls back to a generic message for a node it does not know", () => {
    expect(unreachableNodeMessage(EnvironmentId.make("env-unknown"), NODES)).toBe(
      "This device is not connected. Reconnect to it and try again.",
    );
  });
});
