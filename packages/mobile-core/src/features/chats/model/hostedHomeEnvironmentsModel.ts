import type { EnvironmentId } from "@ryco/contracts";

import type { MobileHostedConnectionState } from "../../../connection/hostedConnectionCoordinator.ts";
import type { CachedHubNodeRecord } from "../../../hostedHub/nodeRoster.ts";
import type { NodeTrustByEnvironment } from "../../../hostedHub/nodeTrust.ts";
import type { buildHomeEnvironments } from "./homeEnvironmentModel.ts";
import { buildMobileNativeWorkspaceCatalog } from "./nativeWorkspaceCatalogModel.ts";
import { deriveNodeTrustByEnvironment } from "./nodeTrustModel.ts";

type HomeInput = Parameters<typeof buildHomeEnvironments>[0];

/**
 * The Hub's machines as `buildHomeEnvironments` takes them: only those whose
 * metadata this device may show. Every machine of the roster counts, not just the
 * connected ones, so saved content always has a label to render against.
 */
export function hostedHomeEnvironments(input: {
  readonly roster: ReadonlyArray<CachedHubNodeRecord>;
  readonly connections: ReadonlyArray<MobileHostedConnectionState>;
  readonly deliveryUnknownEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly trustByEnvironmentId: NodeTrustByEnvironment;
  readonly shellCurrentByEnvironmentId: Readonly<Record<string, boolean>>;
  readonly environmentsWithApi: ReadonlySet<string>;
}): Required<
  Pick<
    HomeInput,
    "cachedHubNodes" | "deliveryUnknownEnvironmentIds" | "hosted" | "trustByEnvironmentId"
  >
> {
  const readable = new Set(
    buildMobileNativeWorkspaceCatalog({
      nodes: input.roster,
      connections: input.connections,
      trustByEnvironmentId: input.trustByEnvironmentId,
      deliveryUnknownEnvironmentIds: input.deliveryUnknownEnvironmentIds,
    })
      .filter((machine) => machine.canReadMetadata && machine.cacheDisposition === "available")
      .map((machine) => machine.environmentId),
  );
  return {
    hosted: input.connections
      .filter((connection) => readable.has(connection.environmentId))
      .map((connection) => ({
        environmentId: connection.environmentId,
        label: connection.label,
        transportStatus: connection.transportStatus,
        sessionStatus: connection.sessionStatus,
        role: connection.effectiveRole,
        shellCurrent: input.shellCurrentByEnvironmentId[connection.environmentId] === true,
        apiAvailable: input.environmentsWithApi.has(connection.environmentId),
      })),
    cachedHubNodes: input.roster
      .filter((node) => readable.has(node.environmentId))
      .map((node) => ({
        environmentId: node.environmentId,
        label: node.label,
        role: node.effectiveRole,
        revokedAt: node.revokedAt,
        presenceOnline: node.presenceOnline,
        lastHeartbeatAt: node.lastHeartbeatAt,
        lastAuthenticatedAt: node.lastAuthenticatedAt,
      })),
    deliveryUnknownEnvironmentIds: input.deliveryUnknownEnvironmentIds,
    trustByEnvironmentId: deriveNodeTrustByEnvironment({
      authoritativeTrustByEnvironmentId: input.trustByEnvironmentId,
    }),
  };
}
