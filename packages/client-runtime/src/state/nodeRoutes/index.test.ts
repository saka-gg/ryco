import { EnvironmentId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { nodeRouteOrder, publishNodeConnection, useNodeRoutesStore } from "./index.ts";

describe("node routes", () => {
  it("completes a stored order with the kinds it does not name, each once", () => {
    expect(nodeRouteOrder(undefined)).toEqual(["lan", "tailscale", "public", "hub"]);
    expect(nodeRouteOrder(["hub", "lan", "hub"])).toEqual(["hub", "lan", "tailscale", "public"]);
  });

  it("keeps one status per device, and forgets it with null", () => {
    const environmentId = EnvironmentId.make("env-a");
    publishNodeConnection(environmentId, {
      routes: [{ kind: "hub", address: null, state: "in-use", checkedAt: 1 }],
      inUse: "hub",
      connectedAt: 1,
      roundTripMs: null,
    });
    expect(useNodeRoutesStore.getState().byEnvironmentId[environmentId]?.inUse).toBe("hub");
    publishNodeConnection(environmentId, null);
    expect(useNodeRoutesStore.getState().byEnvironmentId).toEqual({});
  });
});
