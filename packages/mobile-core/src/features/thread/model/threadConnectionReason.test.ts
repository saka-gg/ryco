import type { HostedHubNode, HostedHubState } from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { CachedHubNodeRecord } from "../../../hostedHub/nodeRoster.ts";
import { deriveThreadConnectionRetarget } from "./threadConnectionReason.ts";

const ENV_A = "env-a" as EnvironmentId;
const ENV_B = "env-b" as EnvironmentId;
const ENV_DIRECT = "env-direct" as EnvironmentId;

function node(
  nodeId: string,
  environmentId: EnvironmentId,
  overrides: { revokedAt?: number | null; online?: boolean } = {},
): HostedHubNode {
  return {
    id: nodeId,
    environmentId,
    label: nodeId,
    effectiveRole: "operator",
    revokedAt: overrides.revokedAt ?? null,
    platformOs: "darwin",
    platformArch: "arm64",
    clientVersion: "1",
    createdAt: 0,
    updatedAt: 0,
    revocationReasonCode: null,
    grant: { id: "grant", role: "operator" },
    lastAuthenticatedAt: null,
    presence: { online: overrides.online ?? true, lastHeartbeatAt: null },
  };
}

function hubState(overrides: Partial<HostedHubState> = {}): HostedHubState {
  return {
    accountStatus: "authenticated",
    directoryStatus: "ready",
    browserStatus: "current",
    selectedNode: null,
    selectionStatus: "none",
    nodes: [],
    ...overrides,
  } as HostedHubState;
}

function rosterRecord(nodeId: string, environmentId: EnvironmentId): CachedHubNodeRecord {
  return {
    nodeId,
    environmentId,
    label: nodeId,
    effectiveRole: "operator",
    revokedAt: null,
    presenceOnline: true,
    lastHeartbeatAt: null,
    lastAuthenticatedAt: null,
    observedAt: 1,
  };
}

describe("thread connection retarget decision", () => {
  /**
   * Prevents the dual-plane leak: a hosted connection built for an environment
   * the direct plane already owns is rejected by `supervisor.register` after
   * its socket is live, orphaning it.
   */
  it("leaves a direct-plane environment alone even when the hosted store says it is selectable", () => {
    expect(
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: true,
        hostedAvailable: true,
        state: hubState({ nodes: [node("node-a", ENV_A)] }),
        rosterEntry: rosterRecord("node-a", ENV_A),
      }),
    ).toEqual({ kind: "none" });
  });

  /**
   * Prevents a re-dispatch loop: without this the engine would keep asking for
   * a selection it already has, and `selectNode` would silently no-op forever.
   */
  it("reports nothing to do once the environment is already the hosted selection", () => {
    expect(
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hostedAvailable: true,
        state: hubState({
          nodes: [node("node-a", ENV_A)],
          selectedNode: node("node-a", ENV_A),
        }),
        rosterEntry: rosterRecord("node-a", ENV_A),
      }),
    ).toEqual({ kind: "none" });
  });

  it("reacquires a selected environment whose bounded connection was released", () => {
    expect(
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hasHostedConnection: false,
        hostedAvailable: true,
        state: hubState({
          nodes: [node("node-a", ENV_A)],
          selectedNode: node("node-a", ENV_A),
        }),
        rosterEntry: rosterRecord("node-a", ENV_A),
      }),
    ).toEqual({ kind: "retarget", nodeId: "node-a" });
  });

  /**
   * Prevents this feature from touching non-hosted rows: opening a thread on a
   * plain direct or unknown environment must not publish a degraded reason.
   */
  it("ignores environments neither the roster nor the directory knows", () => {
    expect(
      deriveThreadConnectionRetarget({
        environmentId: ENV_DIRECT,
        hasDirectEnvironment: false,
        hostedAvailable: false,
        state: hubState({ accountStatus: "signed-out", nodes: [node("node-a", ENV_A)] }),
        rosterEntry: null,
      }),
    ).toEqual({ kind: "none" });
  });

  /**
   * Prevents a permanent spinner on a build with no hosted config or no usable
   * hardware key: the roster can still name the node, but nothing can connect.
   */
  it("degrades to hosted-unavailable when the build cannot open hosted sessions", () => {
    expect(
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hostedAvailable: false,
        state: hubState({ nodes: [node("node-a", ENV_A)] }),
        rosterEntry: rosterRecord("node-a", ENV_A),
      }),
    ).toEqual({ kind: "degraded", reason: "hosted-unavailable" });
  });

  /**
   * Prevents both failure modes of the account axis: a signed-out user waiting
   * on a spinner that will never resolve, and a mid-sign-in user being told to
   * sign in again half a second before the session lands.
   */
  it("degrades to signed-out for terminal account states and waits out the transients", () => {
    const forAccount = (accountStatus: HostedHubState["accountStatus"]) =>
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hostedAvailable: true,
        state: hubState({ accountStatus, nodes: [node("node-a", ENV_A)] }),
        rosterEntry: rosterRecord("node-a", ENV_A),
      });

    expect(forAccount("signed-out")).toEqual({ kind: "degraded", reason: "signed-out" });
    expect(forAccount("session-expired")).toEqual({ kind: "degraded", reason: "signed-out" });
    expect(forAccount("unavailable")).toEqual({ kind: "degraded", reason: "hub-unreachable" });
    expect(forAccount("authenticating")).toEqual({ kind: "wait" });
    expect(forAccount("signing-out")).toEqual({ kind: "wait" });
  });

  /**
   * Prevents deciding "node missing" from a directory whose last refresh
   * failed — a stale list would report every node as gone and purge nothing
   * back when it recovers.
   */
  it("fails closed on a stale directory and waits while it is still loading", () => {
    const forDirectory = (directoryStatus: HostedHubState["directoryStatus"]) =>
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hostedAvailable: true,
        state: hubState({ directoryStatus, nodes: [] }),
        rosterEntry: rosterRecord("node-a", ENV_A),
      });

    expect(forDirectory("stale")).toEqual({ kind: "degraded", reason: "directory-unavailable" });
    expect(forDirectory("idle")).toEqual({ kind: "wait" });
    expect(forDirectory("loading")).toEqual({ kind: "wait" });
  });

  /**
   * Prevents every app background from being reported as a failure:
   * `browserStatus` leaves "current" on suspend and returns on resume, so a
   * thread opened from a notification must wait rather than degrade.
   */
  it("waits while the browser is away from current instead of failing closed", () => {
    for (const browserStatus of [
      "suspended",
      "offline",
      "checking-access",
      "synchronizing",
      "stale",
    ] as const) {
      expect(
        deriveThreadConnectionRetarget({
          environmentId: ENV_A,
          hasDirectEnvironment: false,
          hostedAvailable: true,
          state: hubState({ browserStatus, nodes: [node("node-a", ENV_A)] }),
          rosterEntry: rosterRecord("node-a", ENV_A),
        }),
      ).toEqual({ kind: "wait" });
    }
  });

  /**
   * Prevents a revoked or de-authorized node's thread from hanging: once the
   * directory is authoritative these are facts, and the screen owes the user a
   * stated reason on top of the cached content.
   */
  it("degrades when a ready directory has lost the node or reports it revoked", () => {
    expect(
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hostedAvailable: true,
        state: hubState({ nodes: [node("node-b", ENV_B)] }),
        rosterEntry: rosterRecord("node-a", ENV_A),
      }),
    ).toEqual({ kind: "degraded", reason: "node-missing" });

    expect(
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hostedAvailable: true,
        state: hubState({ nodes: [node("node-a", ENV_A, { revokedAt: 42 })] }),
        rosterEntry: rosterRecord("node-a", ENV_A),
      }),
    ).toEqual({ kind: "degraded", reason: "revoked" });
  });

  /**
   * Prevents a presence fail-fast from blocking the tap. Presence is a
   * heartbeat observation, not permission; the wake-up attempt is exactly what
   * the user asked for by opening the thread.
   */
  it("retargets a presence-offline node because a thread tap is interactive intent", () => {
    expect(
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hostedAvailable: true,
        state: hubState({ nodes: [node("node-a", ENV_A, { online: false })] }),
        rosterEntry: null,
      }),
    ).toEqual({ kind: "retarget", nodeId: "node-a" });
  });

  /**
   * The guard-mirror property. `hostedHubController.selectNode` returns
   * silently — indistinguishably from success — whenever the directory is not
   * ready, the browser is not current, the node is missing or revoked, or the
   * node is already selected. If this model could ever ask for a retarget under
   * one of those conditions, the engine would dispatch, observe nothing, and
   * leave the thread waiting forever. Every retarget the model can produce must
   * therefore satisfy that guard set.
   */
  it("only asks for a retarget under inputs that satisfy selectNode's own guard set", () => {
    const accountStatuses = [
      "signed-out",
      "authenticating",
      "authenticated",
      "signing-out",
      "session-expired",
      "unavailable",
    ] as const;
    const directoryStatuses = ["idle", "loading", "ready", "stale"] as const;
    const browserStatuses = [
      "current",
      "suspended",
      "offline",
      "checking-access",
      "synchronizing",
      "stale",
    ] as const;
    const nodeShapes = ["present", "absent", "revoked"] as const;
    const selections = ["none", "same-environment", "other-node"] as const;
    const selectionStatuses = [
      "none",
      "online",
      "offline",
      "revoked",
      "authorization-removed",
      "incompatible",
    ] as const;

    let retargets = 0;
    let cases = 0;

    for (const accountStatus of accountStatuses) {
      for (const directoryStatus of directoryStatuses) {
        for (const browserStatus of browserStatuses) {
          for (const nodeShape of nodeShapes) {
            for (const selection of selections) {
              for (const selectionStatus of selectionStatuses) {
                for (const hasDirectEnvironment of [false, true]) {
                  for (const hostedAvailable of [false, true]) {
                    for (const withRoster of [false, true]) {
                      cases += 1;
                      const nodes =
                        nodeShape === "absent"
                          ? []
                          : [
                              node("node-a", ENV_A, {
                                revokedAt: nodeShape === "revoked" ? 42 : null,
                              }),
                            ];
                      const selectedNode =
                        selection === "none"
                          ? null
                          : selection === "same-environment"
                            ? node("node-a", ENV_A)
                            : node("node-b", ENV_B);
                      const state = hubState({
                        accountStatus,
                        directoryStatus,
                        browserStatus,
                        nodes,
                        selectedNode,
                        selectionStatus,
                      });
                      const decision = deriveThreadConnectionRetarget({
                        environmentId: ENV_A,
                        hasDirectEnvironment,
                        hostedAvailable,
                        state,
                        rosterEntry: withRoster ? rosterRecord("node-a", ENV_A) : null,
                      });
                      if (decision.kind !== "retarget") continue;
                      retargets += 1;

                      // selectNode's guard set, restated verbatim.
                      expect(state.directoryStatus).toBe("ready");
                      expect(state.browserStatus).toBe("current");
                      const target = state.nodes.find(
                        (candidate) => candidate.id === decision.nodeId,
                      );
                      expect(target).toBeDefined();
                      expect(target?.revokedAt).toBeNull();
                      expect(
                        state.selectedNode?.id === target?.id &&
                          state.selectedNode?.environmentId === target?.environmentId,
                      ).toBe(false);
                      // Plus this model's own preconditions.
                      expect(state.accountStatus).toBe("authenticated");
                      expect(hasDirectEnvironment).toBe(false);
                      expect(hostedAvailable).toBe(true);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    expect(cases).toBe(62_208);
    expect(retargets).toBeGreaterThan(0);
  });

  /**
   * Prevents a revoked-but-still-selected node from reading as satisfied. The
   * relay reports revocation by patching `selectionStatus` while
   * `selectedNode` stays set until the 20s directory poll tears it down; a
   * thread opened inside that window owes the user the revoked reason, not a
   * silent consume of the one-shot intent.
   */
  it("falls through a terminally failed selection instead of declaring satisfaction", () => {
    const base = {
      environmentId: ENV_A,
      hasDirectEnvironment: false,
      hostedAvailable: true,
      rosterEntry: rosterRecord("node-a", ENV_A),
    };

    // Directory already agrees the node is revoked: state the reason.
    expect(
      deriveThreadConnectionRetarget({
        ...base,
        state: hubState({
          selectedNode: node("node-a", ENV_A),
          selectionStatus: "revoked",
          nodes: [node("node-a", ENV_A, { revokedAt: 42 })],
        }),
      }),
    ).toEqual({ kind: "degraded", reason: "revoked" });

    // Directory lists a re-enrolled replacement under a new node id sharing
    // the environment: retarget it — selectNode's already-selected guard
    // compares (id, environmentId) and will not no-op on the new id.
    expect(
      deriveThreadConnectionRetarget({
        ...base,
        state: hubState({
          selectedNode: node("node-a", ENV_A),
          selectionStatus: "authorization-removed",
          nodes: [node("node-a-replacement", ENV_A)],
        }),
      }),
    ).toEqual({ kind: "retarget", nodeId: "node-a-replacement" });

    // Directory still lists the very node that is terminally selected as live:
    // a contradiction the next poll resolves, and dispatching it would silently
    // no-op on selectNode's already-selected guard. Wait, do not dispatch.
    expect(
      deriveThreadConnectionRetarget({
        ...base,
        state: hubState({
          selectedNode: node("node-a", ENV_A),
          selectionStatus: "revoked",
          nodes: [node("node-a", ENV_A)],
        }),
      }),
    ).toEqual({ kind: "wait" });

    // A healthy same-environment selection is still satisfaction.
    expect(
      deriveThreadConnectionRetarget({
        ...base,
        state: hubState({
          selectedNode: node("node-a", ENV_A),
          selectionStatus: "online",
          nodes: [node("node-a", ENV_A)],
        }),
      }),
    ).toEqual({ kind: "none" });
  });

  /**
   * Prevents the cold-start race: at launch the roster hydrates from SQLite
   * behind fire-and-forget imports and the directory starts empty, so "neither
   * knows this environment" is not yet evidence of anything. Deciding "none"
   * there would consume the one-shot intent and strand a deep-linked thread
   * with no reason and no retarget.
   */
  it("waits out an unhydrated roster and empty directory instead of deciding not-our-plane", () => {
    const unknown = (overrides: Partial<HostedHubState>, hostedAvailable = true) =>
      deriveThreadConnectionRetarget({
        environmentId: ENV_A,
        hasDirectEnvironment: false,
        hostedAvailable,
        state: hubState({ nodes: [], ...overrides }),
        rosterEntry: null,
      });

    // Cold start: directory has not answered yet.
    expect(unknown({ directoryStatus: "idle" })).toEqual({ kind: "wait" });
    expect(unknown({ directoryStatus: "loading" })).toEqual({ kind: "wait" });
    // A ready directory that does not know the environment is authoritative.
    expect(unknown({ directoryStatus: "ready" })).toEqual({ kind: "none" });
    // Sign-in still in flight may yet produce a directory.
    expect(unknown({ accountStatus: "authenticating" })).toEqual({ kind: "wait" });
    // Terminal account states cannot prove hub-ness for an unknown environment.
    expect(unknown({ accountStatus: "signed-out" })).toEqual({ kind: "none" });
    // A build that can never open hosted sessions has nothing to wait for.
    expect(unknown({ directoryStatus: "idle" }, false)).toEqual({ kind: "none" });
  });

  /**
   * Prevents a list-order dependency: a directory can list a revoked record
   * alongside its re-enrolled replacement sharing one environment id, and the
   * decision must find the live one wherever it sits.
   */
  it("prefers a live directory record over a revoked one sharing the environment id", () => {
    for (const nodes of [
      [node("node-old", ENV_A, { revokedAt: 42 }), node("node-new", ENV_A)],
      [node("node-new", ENV_A), node("node-old", ENV_A, { revokedAt: 42 })],
    ]) {
      expect(
        deriveThreadConnectionRetarget({
          environmentId: ENV_A,
          hasDirectEnvironment: false,
          hostedAvailable: true,
          state: hubState({ nodes }),
          rosterEntry: null,
        }),
      ).toEqual({ kind: "retarget", nodeId: "node-new" });
    }
  });
});
