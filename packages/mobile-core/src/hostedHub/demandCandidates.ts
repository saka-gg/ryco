import {
  hostedBrowserRevalidated,
  type HostedHubNode,
  type HostedHubState,
} from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";

import type { MobileHostedConnectionState } from "../connection/hostedConnectionCoordinator.ts";
import { workspaceEligibleEnvironmentIds } from "../features/chats/model/nativeNodeEligibilityModel.ts";
import type { NodeTrustByEnvironment } from "./nodeTrust.ts";

export interface HostedDemandCandidate {
  readonly environmentId: EnvironmentId;
  /** Not revoked, online in the directory, trusted, and not owned by the direct connection plane. */
  readonly eligible: boolean;
  /** Its own session is established and it accepted its own current shell snapshot. */
  readonly ready: boolean;
  readonly failed: boolean;
  /** It failed because it refuses this phone, not for one attempt's sake. */
  readonly refused: boolean;
}

export interface HostedDemandCandidates {
  /** The account, session and Space the demand belongs to; null signed out. */
  readonly authority: string | null;
  /**
   * This lifecycle revalidated access and the directory is ready. It does not
   * wait for the selected machine: a browser that only synchronizes that one
   * is as current for every other machine (`hostedBrowserRevalidated`), so the
   * others connect beside it instead of after it.
   */
  readonly current: boolean;
  readonly candidates: ReadonlyArray<HostedDemandCandidate>;
}

/** Whose demand it is and whether it may be acted on, from the hosted store. */
export function hostedDemandScope(
  state: Pick<
    HostedHubState,
    "account" | "accountStatus" | "browserStatus" | "directoryStatus" | "session"
  >,
): Pick<HostedDemandCandidates, "authority" | "current"> {
  return {
    authority:
      state.accountStatus === "authenticated" && state.account !== null
        ? JSON.stringify([state.account.id, state.session?.id, state.session?.activeSpaceId])
        : null,
    current: hostedBrowserRevalidated(state.browserStatus) && state.directoryStatus === "ready",
  };
}

/**
 * The Hub machines a background surface may ask the connection plane for
 * (Home's discovery, the Tasks surfaces): one eligibility rule for both, so
 * an offline, revoked, untrusted or directly paired node never takes a slot.
 */
export function hostedDemandCandidates(input: {
  readonly nodes: ReadonlyArray<HostedHubNode>;
  readonly connections: ReadonlyArray<MobileHostedConnectionState>;
  /** Those whose refusal still stands, though the session that heard it may be gone. */
  readonly refusedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly shellCurrentByEnvironmentId: Readonly<Record<string, boolean>>;
  readonly trustByEnvironmentId: NodeTrustByEnvironment;
  readonly directEnvironmentIds: ReadonlySet<string>;
}): ReadonlyArray<HostedDemandCandidate> {
  const trusted = workspaceEligibleEnvironmentIds(input.trustByEnvironmentId);
  const sessions = new Map(
    input.connections.map((connection) => [connection.environmentId, connection]),
  );
  return input.nodes.map((node) => {
    const session = sessions.get(node.environmentId);
    return {
      environmentId: node.environmentId,
      eligible:
        node.revokedAt === null &&
        node.presence.online &&
        trusted.has(node.environmentId) &&
        !input.directEnvironmentIds.has(node.environmentId),
      ready:
        session?.sessionEstablished === true &&
        session.sessionStatus === "ready" &&
        input.shellCurrentByEnvironmentId[node.environmentId] === true,
      failed: session?.transportStatus === "terminal-failure",
      refused: session?.refused === true || input.refusedEnvironmentIds.has(node.environmentId),
    };
  });
}
