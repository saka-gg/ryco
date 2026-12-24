import type {
  HostedHubAccount,
  HostedHubNode,
  HostedHubSession,
} from "@ryco/client-runtime/authorization";
import { EnvironmentId } from "@ryco/contracts";

export function hubAccount(id: string): HostedHubAccount {
  return { id, displayName: id, role: "owner", createdAt: 0, disabledAt: null };
}

export function hubSession(accountId: string): HostedHubSession {
  return {
    id: `session-${accountId}`,
    accountId,
    createdAt: 0,
    expiresAt: Number.MAX_SAFE_INTEGER,
    lastSeenAt: 0,
    revokedAt: null,
    revocationReasonCode: null,
  };
}

export function hubNode(suffix: string, overrides: Partial<HostedHubNode> = {}): HostedHubNode {
  return {
    id: `node-${suffix}`,
    environmentId: EnvironmentId.make(`env-${suffix}`),
    label: `Machine ${suffix}`,
    platformOs: "darwin",
    platformArch: "arm64",
    clientVersion: "1",
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: null,
    revokedAt: null,
    revocationReasonCode: null,
    grant: { id: `grant-${suffix}`, role: "owner" },
    effectiveRole: "owner",
    presence: { online: true, lastHeartbeatAt: null },
    ...overrides,
  };
}
