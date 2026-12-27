/**
 * Connected apps as integrations (`docs/hub-apps.md`): how one is admitted, what the node's own
 * settings do to it, how its owner blocks and forgets it, and that neither connected apps nor
 * Agent Control turns the other on.
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  AgentControlRequestId,
  type AgentControlExternalIntegration,
  type AgentControlPrincipal,
  ProjectId,
  ThreadId,
  ProviderInstanceId,
} from "@ryco/contracts";
import type { HubAppCallAccess } from "@ryco/contracts/hub-app-calls";
import { HubAppConnectionId } from "@ryco/contracts/hub-apps";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig, type ServerConfigShape } from "../../config.ts";
import { AgentControlAuditRepositoryLive } from "../../persistence/Layers/AgentControlAudit.ts";
import { AgentControlExternalRepositoryLive } from "../../persistence/Layers/AgentControlExternal.ts";
import { AgentControlOperationRepositoryLive } from "../../persistence/Layers/AgentControlOperations.ts";
import { AgentControlProposalRepositoryLive } from "../../persistence/Layers/AgentControlProposals.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { AgentControlExternalIntegrationService } from "../Services/AgentControlExternalIntegration.ts";
import { AgentControlOperationStore } from "../Services/AgentControlOperationStore.ts";
import { AgentControlPolicy } from "../Services/AgentControlPolicy.ts";
import { AgentControlProposalService } from "../Services/AgentControlProposalService.ts";
import { AgentControlProposalStore } from "../Services/AgentControlProposalStore.ts";
import { AgentControlExternalIntegrationServiceLive } from "./AgentControlExternalIntegration.ts";
import { AgentControlExternalTopologyLive } from "./AgentControlExternalTopology.ts";
import { AgentControlOperationStoreLive } from "./AgentControlOperationStore.ts";
import { AgentControlPolicyLive } from "./AgentControlPolicy.ts";
import { AgentControlProposalEventsLive } from "./AgentControlProposalEvents.ts";
import { makeAgentControlProposalServiceLive } from "./AgentControlProposalService.ts";
import { AgentControlProposalStoreLive } from "./AgentControlProposalStore.ts";

const C = AGENT_CONTROL_CAPABILITIES;

// A Hub-connected node, where the loopback listener and its topology check say no.
const config = Layer.succeed(ServerConfig, {
  host: "0.0.0.0",
  tailscaleServeEnabled: true,
  hubConnector: { enabled: true },
  stateDir: "/nonexistent",
} as ServerConfigShape);

const node = (features: { readonly agentControl: boolean; readonly hubApps: boolean }) =>
  it.layer(
    Layer.mergeAll(
      AgentControlExternalIntegrationServiceLive,
      makeAgentControlProposalServiceLive({ disablePeriodicExpirySweep: true }),
      AgentControlOperationStoreLive,
    ).pipe(
      Layer.provideMerge(AgentControlProposalStoreLive),
      Layer.provideMerge(AgentControlProposalEventsLive),
      Layer.provideMerge(AgentControlPolicyLive),
      Layer.provideMerge(
        Layer.mergeAll(
          AgentControlExternalRepositoryLive,
          AgentControlProposalRepositoryLive,
          AgentControlOperationRepositoryLive,
          AgentControlAuditRepositoryLive,
        ),
      ),
      Layer.provideMerge(
        ServerSettingsService.layerTest({
          agentControl: { enabled: features.agentControl },
          hubApps: { enabled: features.hubApps },
        }),
      ),
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provideMerge(AgentControlExternalTopologyLive),
      Layer.provide(config),
    ),
  );

let connections = 0;
const newConnection = () => {
  connections += 1;
  return HubAppConnectionId.make(`hac_${String(connections).padStart(22, "0")}`);
};

const access = (overrides: Partial<HubAppCallAccess> = {}): HubAppCallAccess => ({
  role: "owner",
  permissions: ["projects:read", "threads:read", "threads:write"],
  maxRuntimeMode: "full-access",
  approvals: "none",
  projectIds: null,
  ...overrides,
});

const admit = (
  connectionId: HubAppConnectionId,
  overrides: Partial<HubAppCallAccess> = {},
  name = "ChatGPT",
) =>
  Effect.flatMap(AgentControlExternalIntegrationService, (integrations) =>
    integrations.admitConnectedApp({ connectionId, name, access: access(overrides) }),
  );

const reasonOf = (error: { readonly _tag: string; readonly reason?: unknown }) =>
  error._tag === "AgentControlExternalIntegrationError" ? error.reason : error._tag;

const principalOf = (integration: AgentControlExternalIntegration): AgentControlPrincipal => ({
  kind: "external-integration",
  integrationId: integration.integrationId,
  hubConnectionId: integration.hubConnectionId!,
  routine: true,
});

const sessionPrincipal: AgentControlPrincipal = {
  kind: "provider-session",
  threadId: ThreadId.make("agent-thread"),
  providerInstanceId: ProviderInstanceId.make("codex"),
};

const submission = (principal: AgentControlPrincipal, requestId: string) => ({
  principal,
  requestId: AgentControlRequestId.make(requestId),
  plan: {
    kind: "sendMessage" as const,
    threadId: ThreadId.make("target"),
    text: "Go on",
    delivery: "queue" as const,
  },
  riskTags: [],
  promptSummary: "ChatGPT asks to send a message to a thread",
  authorizeRoutine: true,
  now: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});

node({ agentControl: false, hubApps: true })("connected apps on, Agent Control off", (it) => {
  it.effect("makes one integration per app on its first request and writes only changes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const connectionId = newConnection();
      const row = Effect.map(
        sql<{
          readonly id: string;
          readonly updatedAt: string;
        }>`SELECT integration_id AS id, updated_at AS "updatedAt"
           FROM agent_control_external_integrations WHERE hub_connection_id = ${connectionId}`,
        (rows) => rows,
      );
      const [first, second] = yield* Effect.all([admit(connectionId), admit(connectionId)], {
        concurrency: "unbounded",
      });
      assert.strictEqual(first.integrationId, second.integrationId);
      assert.strictEqual(first.hubConnectionId, connectionId);
      assert.strictEqual(first.displayName, "ChatGPT");
      assert.strictEqual(first.clientKind, "generic-mcp");
      assert.deepStrictEqual(first.projectScope, { kind: "all" });

      const before = yield* row;
      assert.strictEqual(before.length, 1);
      yield* admit(connectionId);
      assert.deepStrictEqual(yield* row, before);

      const renamed = yield* admit(connectionId, { projectIds: ["p1"] }, "ChatGPT (work)");
      assert.strictEqual(renamed.integrationId, first.integrationId);
      assert.strictEqual(renamed.displayName, "ChatGPT (work)");
      assert.deepStrictEqual(renamed.projectScope, {
        kind: "selected",
        projectIds: [ProjectId.make("p1")],
      });
      assert.strictEqual((yield* row).length, 1);
    }),
  );

  it.effect("applies the node's ceilings to every read, without a new request", () =>
    Effect.gen(function* () {
      const integrations = yield* AgentControlExternalIntegrationService;
      const settings = yield* ServerSettingsService;
      const app = yield* admit(newConnection());
      assert.include(app.capabilities, C.externalFullAccess);
      assert.include(app.capabilities, C.externalRoutine);

      yield* settings.updateSettings({
        hubApps: { maxRuntimeMode: "auto-accept-edits", approvals: "device" },
      });
      const lowered = yield* integrations.revalidate(app.integrationId);
      assert.notInclude(lowered.capabilities, C.externalFullAccess);
      assert.include(lowered.capabilities, C.externalAutoAcceptEdits);
      assert.notInclude(lowered.capabilities, C.externalRoutine);
      const listed = (yield* integrations.list()).integrations.find(
        ({ integration }) => integration.integrationId === app.integrationId,
      );
      assert.deepStrictEqual(listed?.integration.capabilities, lowered.capabilities);

      yield* settings.updateSettings({
        hubApps: { maxRuntimeMode: "full-access", approvals: "none" },
      });
      assert.deepStrictEqual(yield* integrations.revalidate(app.integrationId), app);
    }),
  );

  it.effect("blocks an app its owner revoked until it is forgotten", () =>
    Effect.gen(function* () {
      const integrations = yield* AgentControlExternalIntegrationService;
      const connectionId = newConnection();
      const app = yield* admit(connectionId);
      yield* integrations.revoke(app.integrationId);
      assert.strictEqual(reasonOf(yield* Effect.flip(admit(connectionId))), "revoked");
      assert.strictEqual(
        reasonOf(yield* Effect.flip(integrations.revalidate(app.integrationId))),
        "revoked",
      );
      assert.isTrue((yield* integrations.delete(app.integrationId)).deleted);
      const again = yield* admit(connectionId);
      assert.notStrictEqual(again.integrationId, app.integrationId);
    }),
  );

  it.effect("never gives an app a way in through the loopback listener", () =>
    Effect.gen(function* () {
      const integrations = yield* AgentControlExternalIntegrationService;
      const settings = yield* ServerSettingsService;
      const sql = yield* SqlClient.SqlClient;
      const { integrationId } = yield* admit(newConnection());
      yield* settings.updateSettings({ agentControl: { enabled: true } });
      // Neither a pairing code nor a credential, and the owner cannot change its access here.
      assert.strictEqual(
        reasonOf(yield* Effect.flip(integrations.update({ integrationId, capabilities: [] }))),
        "hub-managed",
      );
      yield* Effect.flip(integrations.resumePairing(integrationId));
      yield* Effect.flip(integrations.rotateCredential(integrationId));
      yield* settings.updateSettings({ agentControl: { enabled: false } });
      const [stored] = yield* sql<{
        readonly hash: string | null;
        readonly code: string | null;
        readonly state: string;
      }>`SELECT credential_hash AS hash, pairing_code_hash AS code, pairing_state AS state
         FROM agent_control_external_integrations WHERE integration_id = ${integrationId}`;
      assert.deepStrictEqual(stored, { hash: null, code: null, state: "unpaired" });
    }),
  );

  it.effect("limits an app's requests per minute", () =>
    Effect.gen(function* () {
      const integrations = yield* AgentControlExternalIntegrationService;
      const { integrationId, rateLimitPerMinute } = yield* admit(newConnection());
      for (let index = 0; index < rateLimitPerMinute; index += 1) {
        yield* integrations.authorizeTool({ integrationId, tool: "threads.list" });
      }
      assert.strictEqual(
        reasonOf(
          yield* Effect.flip(integrations.authorizeTool({ integrationId, tool: "threads.list" })),
        ),
        "rate-limited",
      );
    }),
  );

  it.effect("runs the proposal pipeline for apps and for nobody else", () =>
    Effect.gen(function* () {
      const policy = yield* AgentControlPolicy;
      const store = yield* AgentControlProposalStore;
      const service = yield* AgentControlProposalService;
      const operations = yield* AgentControlOperationStore;
      const app = yield* admit(newConnection());

      const submitted = yield* service.submit(submission(principalOf(app), "app-1"));
      assert.strictEqual(submitted.proposal.status, "approved");
      const executing = yield* store.beginExecution({
        proposalId: submitted.proposal.proposalId,
        actor: "executor",
        now: new Date().toISOString(),
      });
      const { operation } = yield* operations.createForProposal({
        proposal: executing,
        now: new Date().toISOString(),
      });
      const running = {
        operationId: operation.operationId,
        expectedStatus: "pending" as const,
        nextStatus: "running" as const,
        actor: "executor" as const,
        attempt: 1,
        state: operation.state,
        result: null,
        updatedAt: new Date().toISOString(),
      };
      assert.strictEqual(
        (yield* Effect.flip(operations.transition(running)))._tag,
        "AgentControlDisabledError",
      );
      yield* operations.transition({ ...running, principal: executing.principal });
      assert.include(
        (yield* service.getQueue({})).active.map(({ proposalId }) => proposalId),
        submitted.proposal.proposalId,
      );

      // Agents in Ryco stay off: no tool policy, no request, no approval of an older one.
      assert.isFalse(yield* policy.isEnabled);
      assert.strictEqual(
        (yield* Effect.flip(policy.requireEnabled("tool")))._tag,
        "AgentControlDisabledError",
      );
      assert.strictEqual(
        (yield* Effect.flip(service.submit(submission(sessionPrincipal, "agent-1"))))._tag,
        "AgentControlDisabledError",
      );
      const settings = yield* ServerSettingsService;
      yield* settings.updateSettings({ agentControl: { enabled: true } });
      const older = yield* service.submit({
        ...submission(sessionPrincipal, "agent-2"),
        authorizeRoutine: false,
      });
      yield* settings.updateSettings({ agentControl: { enabled: false } });
      const decidedAt = new Date().toISOString();
      const { proposalId } = older.proposal;
      assert.strictEqual(
        (yield* Effect.flip(service.accept({ proposalId, decidedAt })))._tag,
        "AgentControlDisabledError",
      );
      assert.strictEqual((yield* service.reject({ proposalId, decidedAt })).status, "rejected");
    }),
  );
});

node({ agentControl: true, hubApps: false })("Agent Control on, connected apps off", (it) => {
  it.effect("keeps every app out", () =>
    Effect.gen(function* () {
      const integrations = yield* AgentControlExternalIntegrationService;
      const settings = yield* ServerSettingsService;
      const service = yield* AgentControlProposalService;
      const connectionId = newConnection();
      assert.strictEqual(
        (yield* Effect.flip(admit(connectionId)))._tag,
        "AgentControlDisabledError",
      );

      yield* settings.updateSettings({ hubApps: { enabled: true } });
      const app = yield* admit(connectionId);
      const waiting = yield* service.submit({
        ...submission(principalOf(app), "app-1"),
        authorizeRoutine: false,
      });
      yield* settings.updateSettings({ hubApps: { enabled: false } });
      assert.strictEqual(
        (yield* Effect.flip(integrations.revalidate(app.integrationId)))._tag,
        "AgentControlDisabledError",
      );
      assert.strictEqual(
        (yield* Effect.flip(service.submit(submission(principalOf(app), "app-2"))))._tag,
        "AgentControlDisabledError",
      );
      assert.strictEqual(
        (yield* Effect.flip(
          service.accept({
            proposalId: waiting.proposal.proposalId,
            decidedAt: new Date().toISOString(),
          }),
        ))._tag,
        "AgentControlDisabledError",
      );
      // Its owner still sees and removes it.
      assert.lengthOf((yield* integrations.list()).integrations, 1);
      yield* integrations.revoke(app.integrationId);
    }),
  );
});

node({ agentControl: false, hubApps: false })("both off", (it) => {
  it.effect("answers nothing", () =>
    Effect.gen(function* () {
      const integrations = yield* AgentControlExternalIntegrationService;
      const service = yield* AgentControlProposalService;
      for (const error of [
        yield* Effect.flip(integrations.list()),
        yield* Effect.flip(admit(newConnection())),
        yield* Effect.flip(service.getQueue({})),
      ]) {
        assert.strictEqual(error._tag, "AgentControlDisabledError");
      }
    }),
  );
});
