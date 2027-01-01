/**
 * Starts a connected app's approved command, and ends it when it takes too long or when its app may no
 * longer run commands here. Loaded with the first one.
 *
 * @module agentControl/appCommandRuns
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  type AgentControlPrincipal,
  type AgentControlProposalId,
  type AgentControlRunCommandPlan,
} from "@ryco/contracts";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@ryco/shared/projectScripts";
import { Clock, Effect, Option, type Scope } from "effect";

import type { ProjectionThreadCheckpointContext } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { TerminalManagerShape } from "../terminal/Services/Manager.ts";
import { APP_COMMAND_CHECK_MS, APP_COMMAND_MAX_MS, appCommandsIn } from "./appCommands.ts";
import type { AgentControlExternalIntegrationServiceShape } from "./Services/AgentControlExternalIntegration.ts";

export const runAppCommand = <E>(input: {
  readonly proposalId: AgentControlProposalId;
  readonly plan: AgentControlRunCommandPlan;
  readonly principal: AgentControlPrincipal;
  readonly terminals: TerminalManagerShape | undefined;
  readonly integrations:
    | Pick<AgentControlExternalIntegrationServiceShape, "revalidate">
    | undefined;
  readonly checkout: Effect.Effect<Option.Option<ProjectionThreadCheckpointContext>, E>;
  readonly watchIn: Scope.Scope;
}): Effect.Effect<void, E | Error> =>
  Effect.gen(function* () {
    const { plan, principal, proposalId, terminals, integrations } = input;
    if (
      principal.kind !== "external-integration" ||
      terminals === undefined ||
      integrations === undefined
    ) {
      return yield* Effect.fail(new Error("This device cannot run commands for apps."));
    }
    const found = yield* input.checkout;
    if (Option.isNone(found)) {
      return yield* Effect.fail(new Error("The thread has no folder any more."));
    }
    const { projectId, worktreePath, workspaceRoot } = found.value;
    const project = { cwd: workspaceRoot };
    const cwd = projectScriptCwd({ project, worktreePath });
    if (cwd !== plan.cwd) {
      return yield* Effect.fail(
        new Error("The thread works in another folder than when this was asked for."),
      );
    }
    const commands = yield* appCommandsIn(terminals);
    yield* commands.start({
      id: proposalId,
      integrationId: principal.integrationId,
      appName: principal.label ?? "App",
      threadId: plan.threadId,
      command: plan.command,
      cwd,
      worktreePath,
      env: projectScriptRuntimeEnv({ project, worktreePath }),
    });

    const mayGoOn = integrations.revalidate(principal.integrationId).pipe(
      Effect.map(
        ({ capabilities, projectScope }) =>
          capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalRunCommands) &&
          (projectScope.kind === "all" || projectScope.projectIds.includes(projectId)),
      ),
      Effect.orElseSucceed(() => false),
    );
    const startedAt = yield* Clock.currentTimeMillis;
    yield* Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(APP_COMMAND_CHECK_MS);
        const view = yield* commands.look(proposalId);
        if (Option.isNone(view) || view.value.status !== "running") return;
        if ((yield* Clock.currentTimeMillis) - startedAt >= APP_COMMAND_MAX_MS) {
          return yield* commands.stop(proposalId, "time");
        }
        if (!(yield* mayGoOn)) return yield* commands.stop(proposalId, "access");
      }
    }).pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(input.watchIn));
  });
