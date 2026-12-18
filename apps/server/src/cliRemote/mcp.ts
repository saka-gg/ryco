import {
  type AgentControlExternalClientKind,
  AgentControlIntegrationId,
  ProjectId,
} from "@ryco/contracts";
import { Console, Effect, Option } from "effect";
import type { CliRemoteRpcClient } from "./remotes.ts";
import { loadRemoteShell } from "./threads.ts";
import * as setup from "@ryco/shared/externalMcpSetup";
import { AGENT_CONTROL_WS_METHODS } from "@ryco/contracts/agent-control-constants";

type Host = { readonly client: CliRemoteRpcClient; readonly label: string };
type Options = { readonly json: boolean };

export const setupMcp = (
  here: Host,
  flags: Options & {
    readonly client: AgentControlExternalClientKind;
    readonly requestWork: boolean;
    readonly project: Option.Option<string>;
    readonly ssh: Option.Option<string>;
  },
) =>
  Effect.gen(function* () {
    const ssh = Option.getOrUndefined(flags.ssh);
    if (ssh !== undefined && !setup.validMcpSshTarget(ssh))
      return yield* Effect.fail(new Error("Use an SSH host alias or user@host."));
    const id = Option.getOrUndefined(flags.project);
    if (id !== undefined) {
      const snapshot = yield* loadRemoteShell(here.client);
      if (!snapshot.projects.some((project) => project.id === id))
        return yield* Effect.fail(new Error("Project ID not found on this machine."));
    }
    const { detail } = yield* here.client[AGENT_CONTROL_WS_METHODS.createIntegration]({
      displayName: flags.client,
      clientKind: flags.client,
      pairOnHost: true,
      capabilities: flags.requestWork
        ? setup.EXTERNAL_MCP_SUPERVISED_GRANTS
        : setup.EXTERNAL_MCP_READ_GRANTS,
      projectScope:
        id === undefined ? { kind: "all" } : { kind: "selected", projectIds: [ProjectId.make(id)] },
      rateLimitPerMinute: 60,
      activeTaskLimit: 1,
      expiresAt: null,
    });
    if (detail.integration.pairingState !== "paired")
      return yield* Effect.fail(
        new Error("Update the running Ryco server to pair on this machine."),
      );
    const configuration = setup.externalMcpConfiguration(flags.client, detail.setup, ssh);
    yield* Console.log(
      flags.json
        ? JSON.stringify({
            machine: here.label,
            integrationId: detail.integration.integrationId,
            configuration,
          })
        : configuration,
    );
  });

export const listMcp = (here: Host, flags: Options) =>
  Effect.gen(function* () {
    const { integrations, topology } = yield* here.client[
      AGENT_CONTROL_WS_METHODS.listIntegrations
    ]({});
    const rows = integrations.map(({ integration }) => integration);
    yield* Console.log(
      flags.json
        ? JSON.stringify({ topology, integrations: rows })
        : [
            ...(topology.available ? [] : [topology.reason]),
            ...(rows.length === 0
              ? ["No integrations."]
              : rows.map((row) =>
                  [
                    row.integrationId,
                    row.revokedAt
                      ? "revoked"
                      : row.expiresAt !== null && Date.parse(row.expiresAt) <= Date.now()
                        ? "expired"
                        : row.pairingState,
                    row.displayName,
                  ].join("  "),
                )),
          ].join("\n"),
    );
  });

export const revokeMcp = (here: Host, flags: Options & { readonly id: string }) =>
  Effect.gen(function* () {
    const { integration } = yield* here.client[AGENT_CONTROL_WS_METHODS.revokeIntegration]({
      integrationId: AgentControlIntegrationId.make(flags.id),
    });
    yield* Console.log(
      flags.json ? JSON.stringify(integration) : "Revoked " + integration.integrationId,
    );
  });
