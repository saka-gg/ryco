/**
 * Records what integrations change on this node, for the person who let them in: connected apps
 * (`docs/hub-apps.md`) and MCP clients paired with this node.
 *
 * - The server log gets a line when a change is asked for, decided, done or failed, when an
 *   integration is added, changed, blocked or removed here, and when connected apps are switched
 *   on, off or limited (`integrationLog.ts` has the line of each request).
 * - A chat gets a note for what is done to it without a message: stopped, renamed, archived. A
 *   message names its integration itself (`@ryco/shared/interThreadMessage`).
 *
 * Both are for people to read later. Neither holds up or fails the change it is about.
 * Loaded after boot by `AgentControlExternalMcpServer`.
 *
 * @module agentControl/integrationRecorder
 */
import {
  CommandId,
  EventId,
  type AgentControlActionPlan,
  type AgentControlIntegrationId,
  type AgentControlProposal,
  type ServerSettings,
  type ThreadId,
} from "@ryco/contracts";
import { INTEGRATION_ACTION_ACTIVITY_KIND } from "@ryco/contracts/orchestration";
import { Effect, Option, PubSub, Stream } from "effect";

import { shortCommand } from "../terminal/agent/render.ts";
import { redactAgentControlSecretText } from "./secretRedaction.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type {
  AgentControlExternalRepositoryShape,
  StoredAgentControlExternalIntegration,
} from "../persistence/Services/AgentControlExternal.ts";
import type { ServerSettingsShape } from "../serverSettings.ts";
import type { AgentControlExternalIntegrationServiceShape } from "./Services/AgentControlExternalIntegration.ts";
import type { AgentControlProposalEventsShape } from "./Services/AgentControlProposalEvents.ts";

export interface IntegrationRecorderDeps {
  readonly proposalEvents: Pick<AgentControlProposalEventsShape, "changes">;
  readonly integrations: Pick<AgentControlExternalIntegrationServiceShape, "subscribeChanges">;
  readonly repository: Pick<AgentControlExternalRepositoryShape, "getIntegration">;
  readonly settings: Pick<ServerSettingsShape, "getSettings" | "streamChanges">;
  readonly engine: Pick<OrchestrationEngineShape, "dispatch">;
}

type IntegrationPrincipal = Extract<
  AgentControlProposal["principal"],
  { readonly kind: "external-integration" }
>;

/** Statuses kept to tell a new one from a republished proposal. */
const SEEN_PROPOSALS_MAX = 1_000;

const who = (principal: IntegrationPrincipal) => ({
  via: principal.hubConnectionId === undefined ? "mcp" : "app",
  name: principal.label ?? "unknown",
  integrationId: principal.integrationId,
  ...(principal.hubConnectionId === undefined ? {} : { connectionId: principal.hubConnectionId }),
});

/** What a plan is about, by id. */
const targets = (plan: AgentControlActionPlan, result: AgentControlProposal["result"]) => {
  const done = result?.outcome === "completed" ? result : null;
  const threadIds =
    "threadId" in plan && typeof plan.threadId === "string"
      ? [plan.threadId]
      : (done?.createdThreadIds ?? []);
  const projectIds =
    plan.kind === "createThreads"
      ? [...new Set(plan.entries.map((entry) => entry.projectId))]
      : "projectId" in plan && typeof plan.projectId === "string"
        ? [plan.projectId]
        : (done?.createdProjectIds ?? []);
  return {
    ...(threadIds.length === 0 ? {} : { threadId: threadIds.join(",") }),
    ...(projectIds.length === 0 ? {} : { projectId: projectIds.join(",") }),
  };
};

/** What the integration did to a chat that shows no message of it; null for everything else. */
const actionIn = ({
  plan,
  result,
}: Pick<AgentControlProposal, "plan" | "result">): {
  readonly threadId: ThreadId;
  readonly action: string;
  readonly text: string;
} | null => {
  const execution = result?.outcome === "completed" ? result.execution : undefined;
  if (plan.kind === "interruptThread") {
    // A stop that had nothing to stop.
    if (execution?.interrupt === undefined) return null;
    return { threadId: plan.threadId, action: "stopped", text: "stopped this turn" };
  }
  if (plan.kind === "removeQueuedMessages") {
    const count = execution?.removedMessageIds?.length ?? 0;
    return count === 0
      ? null
      : {
          threadId: plan.threadId,
          action: "removed-queued",
          text: count === 1 ? "removed a queued message" : `removed ${count} queued messages`,
        };
  }
  if (plan.kind === "runCommand") {
    return {
      threadId: plan.threadId,
      action: "ran-command",
      text: `ran a command: ${shortCommand(redactAgentControlSecretText(plan.command))}`,
    };
  }
  if (plan.kind !== "updateThread") return null;
  const did = [
    ...(plan.title === undefined
      ? []
      : [{ action: "renamed", text: `renamed this thread to “${plan.title}”` }]),
    ...(plan.archived === undefined
      ? []
      : [
          plan.archived
            ? { action: "archived", text: "archived this thread" }
            : { action: "restored", text: "restored this thread from the archive" },
        ]),
    ...(plan.modelSelection === undefined
      ? []
      : [{ action: "changed-model", text: `switched the model to ${plan.modelSelection.model}` }]),
  ];
  const [first] = did;
  return first === undefined
    ? null
    : {
        threadId: plan.threadId,
        action: first.action,
        text: did.map(({ text }) => text).join(" and "),
      };
};

const accessOf = (stored: StoredAgentControlExternalIntegration) => ({
  via: stored.hubConnectionId === null ? "mcp" : "app",
  name: stored.displayName,
  integrationId: stored.integrationId,
  ...(stored.hubConnectionId === null ? {} : { connectionId: stored.hubConnectionId }),
  capabilities: stored.capabilities.join(","),
  projects:
    stored.projectScope.kind === "all" ? "all" : String(stored.projectScope.projectIds.length),
});

export const runIntegrationRecorder = (deps: IntegrationRecorderDeps) =>
  Effect.gen(function* () {
    const seen = new Map<string, AgentControlProposal["status"]>();

    const noteInThread = (proposal: AgentControlProposal, principal: IntegrationPrincipal) => {
      const did = actionIn(proposal);
      if (did === null) return Effect.void;
      const createdAt = proposal.updatedAt;
      const name = principal.label ?? "An integration";
      return Effect.suspend(() =>
        deps.engine.dispatch({
          type: "thread.activity.append",
          // One per change, however often its end is seen.
          commandId: CommandId.make(`integration-action:${proposal.proposalId}`),
          threadId: did.threadId,
          activity: {
            id: EventId.make(`integration-action:${proposal.proposalId}`),
            tone: "info",
            kind: INTEGRATION_ACTION_ACTIVITY_KIND,
            summary: `${name} ${did.text}`,
            payload: {
              via: principal.hubConnectionId === undefined ? "mcp" : "app",
              name,
              brand: principal.hubAppBrand ?? null,
              action: did.action,
            },
            turnId: null,
            createdAt,
          },
          createdAt,
        }),
      ).pipe(Effect.ignoreCause({ log: true }));
    };

    const recordProposal = (proposal: AgentControlProposal) =>
      Effect.gen(function* () {
        const { principal } = proposal;
        if (principal.kind !== "external-integration") return;
        if (seen.get(proposal.proposalId) === proposal.status) return;
        seen.delete(proposal.proposalId);
        seen.set(proposal.proposalId, proposal.status);
        if (seen.size > SEEN_PROPOSALS_MAX) seen.delete(seen.keys().next().value!);
        const { result } = proposal;
        const bad = proposal.status === "failed" || proposal.status === "rejected";
        yield* (bad ? Effect.logWarning : Effect.logInfo)("integration.change", {
          ...who(principal),
          proposalId: proposal.proposalId,
          change: proposal.plan.kind,
          status: proposal.status,
          // Whether the app's access let it run at once, or a person decides.
          approval: principal.routine === true ? "not-needed" : "person",
          ...targets(proposal.plan, result),
          ...(result?.outcome === "failed" ? { code: result.error.code } : {}),
        });
        if (proposal.status === "completed") yield* noteInThread(proposal, principal);
      });

    const known = new Map<AgentControlIntegrationId, string>();
    const recordIntegration = (integrationId: AgentControlIntegrationId) =>
      Effect.gen(function* () {
        const found = yield* deps.repository.getIntegration(integrationId);
        if (Option.isNone(found)) {
          known.delete(integrationId);
          return yield* Effect.logInfo("integration.removed", { integrationId });
        }
        const stored = found.value;
        const access = accessOf(stored);
        // A paired client reports pairing and rotation here too: only what differs is a line.
        const now = JSON.stringify([access, stored.revokedAt, stored.pairingState]);
        if (known.get(integrationId) === now) return;
        known.set(integrationId, now);
        yield* stored.revokedAt !== null
          ? Effect.logWarning("integration.blocked", access)
          : Effect.logInfo(
              stored.createdAt === stored.updatedAt ? "integration.added" : "integration.changed",
              { ...access, pairing: stored.pairingState },
            );
      }).pipe(Effect.ignoreCause({ log: true }));

    // Unread settings make the first change a line too, which says how things stand.
    let hubApps = yield* deps.settings.getSettings.pipe(
      Effect.map((settings) => JSON.stringify(settings.hubApps)),
      Effect.orElseSucceed(() => ""),
    );
    const recordSettings = (settings: ServerSettings) =>
      Effect.suspend(() => {
        const next = JSON.stringify(settings.hubApps);
        if (next === hubApps) return Effect.void;
        hubApps = next;
        return Effect.logInfo("connected-apps.setting", settings.hubApps);
      });

    const integrationChanges = yield* deps.integrations.subscribeChanges;
    yield* Effect.all(
      [
        deps.proposalEvents.changes.pipe(
          Stream.runForEach((event) =>
            event.completionReturnsOnly === true ? Effect.void : recordProposal(event.proposal),
          ),
        ),
        Effect.forever(Effect.flatMap(PubSub.take(integrationChanges), recordIntegration)),
        Stream.runForEach(deps.settings.streamChanges, recordSettings),
      ],
      { concurrency: "unbounded", discard: true },
    );
  });
