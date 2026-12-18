import { externalMcpConfiguration } from "@ryco/shared/externalMcpSetup";
import type {
  AgentControlExternalClientKind,
  AgentControlExternalSetup,
  AgentControlIntegrationId,
} from "@ryco/contracts";

export interface ExternalSetupRuntime {
  readonly command: string;
  readonly entryPoint: string | null;
  readonly stateDir: string;
  readonly isElectron?: boolean;
}

const bridgeArgs = (
  runtime: ExternalSetupRuntime,
  action: "pair" | "serve",
  integrationId: AgentControlIntegrationId,
): ReadonlyArray<string> => [
  ...(runtime.entryPoint === null ? [] : [runtime.entryPoint]),
  "mcp",
  action,
  "--integration",
  integrationId,
  "--state-dir",
  runtime.stateDir,
];

export const currentExternalSetupRuntime = (stateDir: string): ExternalSetupRuntime => ({
  command: process.execPath,
  entryPoint: process.argv[1] ? process.argv[1] : null,
  stateDir,
  isElectron: process.versions.electron !== undefined,
});

export const makeExternalIntegrationSetup = (input: {
  readonly integrationId: AgentControlIntegrationId;
  readonly clientKind: AgentControlExternalClientKind;
  readonly runtime: ExternalSetupRuntime;
}): AgentControlExternalSetup => {
  const pairCommand = {
    command: input.runtime.command,
    args: [...bridgeArgs(input.runtime, "pair", input.integrationId)],
  };
  const serveCommand = {
    command: input.runtime.command,
    args: [...bridgeArgs(input.runtime, "serve", input.integrationId)],
  };
  const electron = input.runtime.isElectron === true;
  return {
    pairCommand,
    serveCommand,
    electron,
    configuration: externalMcpConfiguration(input.clientKind, { serveCommand, electron }),
  };
};
