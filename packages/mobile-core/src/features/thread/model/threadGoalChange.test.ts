import { createKnownEnvironment } from "@ryco/client-runtime/knownEnvironment";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";
import { expect, it, vi } from "vite-plus/test";

import {
  readNodeMethodCapability,
  type NodeMethodCapability,
} from "../../../connection/nodeMethodCapability.ts";
import { threadGoalBlock } from "./threadGoalChange.ts";

/** The machine's own Hub session, which is not ready yet. */
vi.mock("../../../connection/hostedConnectionCoordinator.ts", () => ({
  getMobileHostedConnectionCoordinator: () => ({
    read: () => ({
      effectiveRole: "owner",
      transportStatus: "online",
      attemptPrepared: true,
      sessionEstablished: true,
      sessionStatus: "synchronizing",
    }),
  }),
}));

const capabilityOf = (source: "hub-hosted" | "manual") =>
  readNodeMethodCapability(
    {
      knownEnvironment: createKnownEnvironment({
        label: "Studio",
        source,
        target: { httpBaseUrl: "http://studio.test", wsBaseUrl: "ws://studio.test" },
      }),
    },
    EnvironmentId.make("studio"),
    ORCHESTRATION_WS_METHODS.dispatchCommand,
  );

it("is open on a connected machine that was paired directly", () => {
  const capability = capabilityOf("manual");
  expect(threadGoalBlock({ connected: true, capability })).toBeNull();
  expect(threadGoalBlock({ connected: false, capability })).toBe("Reconnect to change the goal.");
});

it("is closed on a Hub machine whose session does not allow commands, though it is connected", () => {
  const capability = capabilityOf("hub-hosted");
  expect(capability.allowed).toBe(false);
  expect(threadGoalBlock({ connected: true, capability })).toBe(capability.reason);
});

it("names the role to a viewer, who gains nothing by reconnecting", () => {
  const capability: NodeMethodCapability = {
    hub: true,
    allowed: false,
    reason: "Viewers can only watch.",
    kind: "role",
  };
  for (const connected of [true, false]) {
    expect(threadGoalBlock({ connected, capability })).toBe("Viewers can only watch.");
  }
});
