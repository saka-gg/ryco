import { AGENT_CONTROL_WS_METHODS } from "@ryco/contracts/agent-control-constants";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const READY = {
  effectiveRole: "operator",
  transportStatus: "online",
  sessionStatus: "ready",
  attemptPrepared: true,
  sessionEstablished: true,
};
const session = vi.hoisted(() => ({ record: null as object | null }));
vi.mock("./hostedConnectionCoordinator.ts", () => ({
  getMobileHostedConnectionCoordinator: () => ({ read: () => session.record }),
}));

import { mayDispatchThreadCommands } from "../features/chats/model/undoContext.ts";
import { readNodeMethodCapability } from "./nodeMethodCapability.ts";

const MACHINE = EnvironmentId.make("machine");
const reachedBy = (source: "hub-hosted" | "manual") => ({
  knownEnvironment: {
    id: "machine",
    label: "Studio",
    source,
    target: { httpBaseUrl: "http://127.0.0.1:9/", wsBaseUrl: "ws://127.0.0.1:9/" },
  },
});
const hub = (method: string = ORCHESTRATION_WS_METHODS.dispatchCommand) =>
  readNodeMethodCapability(reachedBy("hub-hosted"), MACHINE, method);

beforeEach(() => {
  session.record = READY;
});

describe("what a machine takes from this phone", () => {
  it("asks a Hub machine's own session", () => {
    expect(hub()).toEqual({ hub: true, allowed: true, reason: null, kind: "ready" });
  });

  it.each([
    ["no session", "stale", null],
    ["another transport", "stale", { ...READY, transportStatus: "reconnecting" }],
    ["a shell that has not come", "stale", { ...READY, sessionStatus: "synchronizing" }],
    ["a delivery nobody confirmed", "stale", { ...READY, sessionStatus: "delivery-unknown" }],
    ["an attempt not prepared", "stale", { ...READY, attemptPrepared: false }],
    ["a session not established", "stale", { ...READY, sessionEstablished: false }],
    ["a viewer", "role", { ...READY, effectiveRole: "viewer" }],
    ["an unknown role", "role", { ...READY, effectiveRole: null }],
  ])("refuses a change with %s, and says why", (_case, kind, record) => {
    session.record = record;
    expect(hub()).toEqual({ hub: true, allowed: false, reason: expect.any(String), kind });
    const readDirectRole = vi.fn(() => "owner" as const);
    expect(mayDispatchThreadCommands(reachedBy("hub-hosted"), MACHINE, readDirectRole)).toBe(false);
    // The pairing's role is no way around the session.
    expect(readDirectRole).not.toHaveBeenCalled();
  });

  it("leaves decisions on Agent Control plans to an owner", () => {
    expect(hub(AGENT_CONTROL_WS_METHODS.acceptProposal).allowed).toBe(false);
    session.record = { ...READY, effectiveRole: "owner" };
    expect(hub(AGENT_CONTROL_WS_METHODS.acceptProposal).allowed).toBe(true);
  });

  it("leaves a directly paired machine to its pairing's role", () => {
    session.record = null;
    const direct = reachedBy("manual");
    expect(
      readNodeMethodCapability(direct, MACHINE, ORCHESTRATION_WS_METHODS.dispatchCommand),
    ).toEqual({ hub: false, allowed: true, reason: null, kind: "ready" });
    expect(mayDispatchThreadCommands(direct, MACHINE, () => "owner")).toBe(true);
    expect(mayDispatchThreadCommands(direct, MACHINE, () => "client")).toBe(false);
    expect(mayDispatchThreadCommands(null, MACHINE, () => "owner")).toBe(false);
  });
});
