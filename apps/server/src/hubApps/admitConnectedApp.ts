/**
 * A connected app's integration on this node (`docs/hub-apps.md`), made from its first request and
 * kept in step with what the Hub says about it since.
 *
 * @module hubApps/admitConnectedApp
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX,
  type AgentControlCapability,
  type AgentControlExternalIntegration,
  type AgentControlExternalProjectScope,
  AgentControlIntegrationId,
  ProjectId,
} from "@ryco/contracts";
import type { HubAppCallAccess } from "@ryco/contracts/hub-app-calls";
import {
  HUB_APP_LATER_PERMISSIONS,
  type HubAppLaterPermission,
  type HubAppPermission,
} from "@ryco/contracts/hub-apps";
import { Effect, Option } from "effect";

import { RUNTIME_CAPABILITY } from "../agentControl/connectedApps.ts";
import { AgentControlExternalIntegrationError } from "../agentControl/Errors.ts";
import type {
  AgentControlExternalIntegrationServiceError,
  AgentControlExternalIntegrationServiceShape,
} from "../agentControl/Services/AgentControlExternalIntegration.ts";
import type {
  AgentControlExternalRepositoryShape,
  StoredAgentControlExternalIntegration,
} from "../persistence/Services/AgentControlExternal.ts";

const C = AGENT_CONTROL_CAPABILITIES;

export const CONNECTED_APP_RATE_LIMIT_PER_MINUTE = 120;
/** A task is active only until its thread started, or while its request waits for a person. */
export const CONNECTED_APP_ACTIVE_TASK_LIMIT = AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX;

/** An app has no sign-in here to note its use, so its requests do, this often at most. */
const LAST_USED_RESOLUTION_MS = 60_000;

const PERMISSION_CAPABILITIES: Record<HubAppPermission, ReadonlyArray<AgentControlCapability>> = {
  "projects:read": [C.externalListProjects],
  "threads:read": [C.externalReadThreads],
  "changes:read": [C.externalReadReviews],
  "threads:write": [
    C.externalCreateTask,
    C.externalReadTask,
    C.externalControlThreads,
    // The person says whether a thread gets its own worktree; the default is that it does.
    C.externalSharedCheckout,
  ],
  "projects:write": [C.externalManageProjects],
};

/** `HUB_APP_LATER_PERMISSIONS`, each of no use without a permission of the first kind. */
const LATER_PERMISSIONS: Record<
  HubAppLaterPermission,
  { readonly needs: HubAppPermission; readonly capability: AgentControlCapability }
> = {
  "queue:write": { needs: "threads:write", capability: C.externalManageQueue },
  "commands:run": { needs: "threads:write", capability: C.externalRunCommands },
};

const WRITES: ReadonlySet<HubAppPermission> = new Set(["threads:write", "projects:write"]);

/** What the Hub granted, as capabilities. A viewer's app only reads, whatever it was given. */
export const connectedAppCapabilities = (
  access: Omit<HubAppCallAccess, "projectIds">,
): ReadonlyArray<AgentControlCapability> => {
  const permissions = access.permissions.filter(
    (permission) => access.role !== "viewer" || !WRITES.has(permission),
  );
  const writes = permissions.some((permission) => WRITES.has(permission));
  return [
    ...new Set([
      ...permissions.flatMap((permission) => PERMISSION_CAPABILITIES[permission]),
      ...HUB_APP_LATER_PERMISSIONS.filter(
        (permission) =>
          access.morePermissions?.includes(permission) === true &&
          permissions.includes(LATER_PERMISSIONS[permission].needs),
      ).map((permission) => LATER_PERMISSIONS[permission].capability),
      ...(writes ? RUNTIME_CAPABILITY[access.maxRuntimeMode] : []),
      ...(writes && access.approvals === "none" ? [C.externalRoutine] : []),
      // An app whose threads have Full access can run any command through one. Below that, a
      // command at once would be more than it has.
      ...(writes && access.approvals === "none" && access.maxRuntimeMode === "full-access"
        ? [C.externalRoutineCommands]
        : []),
    ]),
  ].toSorted();
};

/** `null` is every project of the node, later ones included. */
export const connectedAppProjectScope = (
  projectIds: HubAppCallAccess["projectIds"],
): AgentControlExternalProjectScope =>
  projectIds === null
    ? { kind: "all" }
    : {
        kind: "selected",
        projectIds: [...new Set(projectIds)]
          .filter((id) => id.length > 0 && id.trim() === id)
          .toSorted()
          .map((id) => ProjectId.make(id)),
      };

interface Admission {
  readonly repository: AgentControlExternalRepositoryShape;
  /** Connected apps are on here. */
  readonly requireOn: Effect.Effect<unknown, AgentControlExternalIntegrationServiceError>;
  /** The integration within the node's ceilings, unless its owner blocked it. */
  readonly validate: (
    stored: StoredAgentControlExternalIntegration,
  ) => Effect.Effect<AgentControlExternalIntegration, AgentControlExternalIntegrationServiceError>;
  readonly changed: (integrationId: AgentControlIntegrationId) => Effect.Effect<unknown>;
}

const fail = (
  reason: ConstructorParameters<typeof AgentControlExternalIntegrationError>[0]["reason"],
) => Effect.fail(new AgentControlExternalIntegrationError({ reason }));

/** `admitConnectedApp` of `AgentControlExternalIntegrationService`. */
export const admitConnectedApp = (
  { repository, requireOn, validate, changed }: Admission,
  input: Parameters<AgentControlExternalIntegrationServiceShape["admitConnectedApp"]>[0],
) =>
  Effect.gen(function* () {
    yield* requireOn;
    const wanted = {
      displayName: input.name.trim() || "Connected app",
      projectScope: connectedAppProjectScope(input.access.projectIds),
      capabilities: connectedAppCapabilities(input.access),
    };
    const now = new Date();
    let found = yield* repository.findByHubConnection(input.connectionId);
    if (Option.isNone(found)) {
      const stored: StoredAgentControlExternalIntegration = {
        integrationId: AgentControlIntegrationId.make(crypto.randomUUID()),
        clientKind: "generic-mcp",
        ...wanted,
        rateLimitPerMinute: CONNECTED_APP_RATE_LIMIT_PER_MINUTE,
        activeTaskLimit: CONNECTED_APP_ACTIVE_TASK_LIMIT,
        activeTaskCount: 0,
        expiresAt: null,
        revokedAt: null,
        pairingState: "unpaired",
        pairingCodeHash: null,
        pairingCodeExpiresAt: null,
        pairedAt: null,
        credentialAudience: null,
        credentialHash: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        lastUsedAt: now.toISOString(),
        hubConnectionId: input.connectionId,
      };
      if (yield* repository.insertIntegration(stored)) {
        yield* changed(stored.integrationId);
        return yield* validate(stored);
      }
      // Another request of the same app made it meanwhile.
      found = yield* repository.findByHubConnection(input.connectionId);
      if (Option.isNone(found)) return yield* fail("storage");
    }
    let stored = found.value;
    if (stored.revokedAt !== null) return yield* fail("revoked");
    if (
      stored.displayName !== wanted.displayName ||
      JSON.stringify(stored.projectScope) !== JSON.stringify(wanted.projectScope) ||
      JSON.stringify(stored.capabilities) !== JSON.stringify(wanted.capabilities)
    ) {
      const updated = yield* repository.updateIntegrationSettings({
        integrationId: stored.integrationId,
        clientKind: stored.clientKind,
        ...wanted,
        rateLimitPerMinute: CONNECTED_APP_RATE_LIMIT_PER_MINUTE,
        activeTaskLimit: CONNECTED_APP_ACTIVE_TASK_LIMIT,
        expiresAt: null,
        updatedAt: now.toISOString(),
      });
      if (!updated) return yield* fail("storage");
      stored = { ...stored, ...wanted, updatedAt: now.toISOString() };
      yield* changed(stored.integrationId);
    }
    if (
      stored.lastUsedAt === null ||
      now.getTime() - Date.parse(stored.lastUsedAt) >= LAST_USED_RESOLUTION_MS
    ) {
      yield* repository.touchLastUsed({
        integrationId: stored.integrationId,
        now: now.toISOString(),
      });
    }
    return yield* validate(stored);
  });
