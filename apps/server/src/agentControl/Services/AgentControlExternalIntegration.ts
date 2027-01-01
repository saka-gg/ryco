import type {
  AgentControlCapability,
  AgentControlExternalIntegration,
  AgentControlExternalIntegrationCreateInput,
  AgentControlExternalIntegrationDeleteResult,
  AgentControlExternalIntegrationDetail,
  AgentControlExternalIntegrationListResult,
  AgentControlExternalIntegrationMutationResult,
  AgentControlExternalIntegrationUpdateInput,
  AgentControlExternalPairingResult,
  AgentControlIntegrationId,
  ProjectId,
} from "@ryco/contracts";
import type { HubAppCallAccess } from "@ryco/contracts/hub-app-calls";
import type { HubAppConnectionId } from "@ryco/contracts/hub-apps";
import { Context } from "effect";
import type { Effect, PubSub, Redacted, Scope } from "effect";

import type { AgentControlExternalRepositoryError } from "../../persistence/Errors.ts";
import type {
  AgentControlExternalAuditRecord,
  StoredAgentControlExternalIntegration,
} from "../../persistence/Services/AgentControlExternal.ts";
import type { AgentControlDisabledError, AgentControlExternalIntegrationError } from "../Errors.ts";

export type AgentControlExternalIntegrationServiceError =
  | AgentControlDisabledError
  | AgentControlExternalIntegrationError
  | AgentControlExternalRepositoryError;

export interface AgentControlExternalAuthenticatedIdentity {
  readonly integration: AgentControlExternalIntegration;
}

export interface AgentControlExternalPairingExchange {
  readonly integrationId: AgentControlIntegrationId;
  readonly credential: Redacted.Redacted<string>;
}

export interface AgentControlExternalIntegrationServiceShape {
  readonly list: () => Effect.Effect<
    AgentControlExternalIntegrationListResult,
    AgentControlExternalIntegrationServiceError
  >;
  readonly create: (
    input: AgentControlExternalIntegrationCreateInput,
  ) => Effect.Effect<
    AgentControlExternalPairingResult,
    AgentControlExternalIntegrationServiceError
  >;
  /** Create and store the private bridge credential on this machine. */
  readonly pairOnHost: (
    input: AgentControlExternalIntegrationCreateInput,
  ) => Effect.Effect<
    AgentControlExternalIntegrationDetail,
    AgentControlExternalIntegrationServiceError
  >;
  /** Server-only one-click path. The credential is returned redacted and never enters RPC. */
  readonly createPaired: (input: AgentControlExternalIntegrationCreateInput) => Effect.Effect<
    {
      readonly detail: AgentControlExternalIntegrationDetail;
      readonly credential: Redacted.Redacted<string>;
    },
    AgentControlExternalIntegrationServiceError
  >;
  readonly update: (
    input: AgentControlExternalIntegrationUpdateInput,
  ) => Effect.Effect<
    AgentControlExternalIntegrationMutationResult,
    AgentControlExternalIntegrationServiceError
  >;
  readonly resumePairing: (
    integrationId: AgentControlIntegrationId,
  ) => Effect.Effect<
    AgentControlExternalPairingResult,
    AgentControlExternalIntegrationServiceError
  >;
  readonly revoke: (
    integrationId: AgentControlIntegrationId,
  ) => Effect.Effect<
    AgentControlExternalIntegrationMutationResult,
    AgentControlExternalIntegrationServiceError
  >;
  readonly delete: (
    integrationId: AgentControlIntegrationId,
  ) => Effect.Effect<
    AgentControlExternalIntegrationDeleteResult,
    AgentControlExternalIntegrationServiceError
  >;
  readonly exchangePairing: (input: {
    readonly integrationId: AgentControlIntegrationId;
    readonly pairingCode: string;
  }) => Effect.Effect<
    AgentControlExternalPairingExchange,
    AgentControlExternalIntegrationServiceError
  >;
  /** Server-only credential rotation used by repair/recovery. */
  readonly rotateCredential: (
    integrationId: AgentControlIntegrationId,
  ) => Effect.Effect<
    AgentControlExternalPairingExchange,
    AgentControlExternalIntegrationServiceError
  >;
  readonly authenticate: (
    authorizationHeader: string | undefined,
  ) => Effect.Effect<
    AgentControlExternalAuthenticatedIdentity,
    AgentControlExternalIntegrationServiceError
  >;
  /**
   * The integration a connected app's request acts as (`docs/hub-apps.md`): made on its first
   * request, and brought in line with the name and access the Hub sends. Fails with
   * `AgentControlDisabledError` while connected apps are off here, and with `revoked` for an app
   * the owner blocked on this node. It has no credential and never reaches the loopback listener.
   */
  readonly admitConnectedApp: (input: {
    readonly connectionId: HubAppConnectionId;
    readonly name: string;
    readonly access: HubAppCallAccess;
  }) => Effect.Effect<AgentControlExternalIntegration, AgentControlExternalIntegrationServiceError>;
  /** For a connected app, its access within this node's current ceilings. */
  readonly revalidate: (
    integrationId: AgentControlIntegrationId,
  ) => Effect.Effect<AgentControlExternalIntegration, AgentControlExternalIntegrationServiceError>;
  /** Rate-limit first, then capability/project checks, so failures reveal no resource state. */
  readonly authorizeTool: (input: {
    readonly integrationId: AgentControlIntegrationId;
    readonly tool: string;
    /** Asked again and again while an app watches: its records go once the rate limit is past them. */
    readonly brief?: boolean | undefined;
    readonly requiredCapability?: AgentControlCapability | undefined;
    readonly projectId?: ProjectId | undefined;
  }) => Effect.Effect<AgentControlExternalIntegration, AgentControlExternalIntegrationServiceError>;
  readonly appendAudit: (
    record: Omit<AgentControlExternalAuditRecord, "auditId" | "createdAt">,
  ) => Effect.Effect<void, AgentControlExternalRepositoryError>;
  readonly detailFor: (
    integration: StoredAgentControlExternalIntegration,
  ) => AgentControlExternalIntegrationDetail;
  readonly subscribeChanges: Effect.Effect<
    PubSub.Subscription<AgentControlIntegrationId>,
    never,
    Scope.Scope
  >;
}

export class AgentControlExternalIntegrationService extends Context.Service<
  AgentControlExternalIntegrationService,
  AgentControlExternalIntegrationServiceShape
>()("ryco/agentControl/Services/AgentControlExternalIntegration") {}
