import type { HostedHubNode } from "@ryco/client-runtime/authorization";
import { describe, expect, it } from "vite-plus/test";

import { hubAccount, hubNode, hubSession } from "../../test/support/hubFixtures.ts";
import type { MobileHostedConnectionState } from "../connection/hostedConnectionCoordinator.ts";
import { hostedDemandCandidates, hostedDemandScope } from "./demandCandidates.ts";

const node = hubNode("1");
const { environmentId } = node;

function candidate(
  overrides: {
    readonly node?: Partial<HostedHubNode>;
    readonly trust?: "verified" | "unknown";
    readonly direct?: boolean;
    readonly connection?: Partial<MobileHostedConnectionState>;
    readonly shellCurrent?: boolean;
    readonly refused?: boolean;
  } = {},
) {
  return hostedDemandCandidates({
    nodes: [{ ...node, ...overrides.node }],
    connections: overrides.connection
      ? [{ environmentId, ...overrides.connection } as MobileHostedConnectionState]
      : [],
    refusedEnvironmentIds: new Set(overrides.refused ? [environmentId] : []),
    shellCurrentByEnvironmentId: { [environmentId]: overrides.shellCurrent ?? false },
    trustByEnvironmentId: new Map([[environmentId, overrides.trust ?? "verified"]]),
    directEnvironmentIds: new Set(overrides.direct ? [environmentId] : []),
  })[0]!;
}

describe("hosted demand", () => {
  it("offers a slot only to an online, trusted machine the direct plane does not own", () => {
    expect(candidate().eligible).toBe(true);
    expect(candidate({ node: { revokedAt: 1 } }).eligible).toBe(false);
    expect(
      candidate({ node: { presence: { online: false, lastHeartbeatAt: null } } }).eligible,
    ).toBe(false);
    expect(candidate({ trust: "unknown" }).eligible).toBe(false);
    expect(candidate({ direct: true }).eligible).toBe(false);
  });

  it("calls a machine ready only with its own session and its own current list", () => {
    const connection = { sessionEstablished: true, sessionStatus: "ready" } as const;
    expect(candidate({ connection, shellCurrent: true }).ready).toBe(true);
    expect(candidate({ connection }).ready).toBe(false);
    expect(
      candidate({ connection: { ...connection, sessionEstablished: false }, shellCurrent: true })
        .ready,
    ).toBe(false);
  });

  it("knows a refusal after the session that heard it is gone", () => {
    expect(candidate().refused).toBe(false);
    expect(candidate({ refused: true }).refused).toBe(true);
    expect(candidate({ connection: { refused: true } }).refused).toBe(true);
  });

  it("belongs to nobody while signed out, and is not current before access is revalidated", () => {
    const state = {
      account: hubAccount("account-1"),
      session: hubSession("account-1"),
      accountStatus: "authenticated",
      browserStatus: "current",
      directoryStatus: "ready",
    } as const;
    expect(hostedDemandScope(state)).toEqual({
      authority: JSON.stringify(["account-1", "session-account-1", undefined]),
      current: true,
    });
    expect(hostedDemandScope({ ...state, accountStatus: "signed-out" }).authority).toBeNull();
    expect(hostedDemandScope({ ...state, browserStatus: "stale" }).current).toBe(false);
  });
});
