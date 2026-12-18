import { AGENT_CONTROL_CAPABILITIES } from "@ryco/contracts/agent-control";
import type {
  AgentControlExternalBridgeCommand,
  AgentControlExternalClientKind,
  AgentControlExternalSetup,
} from "@ryco/contracts";

export const EXTERNAL_MCP_READ_GRANTS = [
  AGENT_CONTROL_CAPABILITIES.externalListProjects,
  AGENT_CONTROL_CAPABILITIES.externalReadThreads,
  AGENT_CONTROL_CAPABILITIES.externalReadWorkspaces,
  AGENT_CONTROL_CAPABILITIES.externalReadSettings,
];

export const EXTERNAL_MCP_SUPERVISED_GRANTS = [
  ...EXTERNAL_MCP_READ_GRANTS,
  AGENT_CONTROL_CAPABILITIES.externalCreateWorktree,
  AGENT_CONTROL_CAPABILITIES.externalCreateTask,
  AGENT_CONTROL_CAPABILITIES.externalReadTask,
];

// SSH sends its remote command to a shell as a single string, even with an argv-based client.
const quotePosix = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";

export function externalBridgeCommand(
  command: AgentControlExternalBridgeCommand,
  electron = false,
) {
  return (
    (electron ? "ELECTRON_RUN_AS_NODE=1 " : "") +
    [command.command, ...command.args].map(quotePosix).join(" ")
  );
}

export const validMcpSshTarget = (value: string) =>
  value.length <= 180 &&
  /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/u.test(value);

export function externalMcpConfiguration(
  kind: AgentControlExternalClientKind,
  setup: Pick<AgentControlExternalSetup, "serveCommand" | "electron">,
  sshTarget?: string,
): string {
  if (sshTarget !== undefined && !validMcpSshTarget(sshTarget)) {
    throw new Error("Invalid SSH host alias");
  }
  const name = sshTarget === undefined ? "ryco" : "ryco-" + sshTarget.replaceAll(/[.@]/gu, "-");
  const server =
    sshTarget === undefined
      ? {
          ...setup.serveCommand,
          ...(setup.electron ? { env: { ELECTRON_RUN_AS_NODE: "1" } } : {}),
        }
      : {
          command: "ssh",
          args: [
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "ClearAllForwardings=yes",
            "-o",
            "ForwardAgent=no",
            "--",
            sshTarget,
            externalBridgeCommand(setup.serveCommand, setup.electron),
          ],
        };
  return kind === "codex"
    ? [
        "[mcp_servers." + name + "]",
        "command = " + JSON.stringify(server.command),
        "args = [" + server.args.map((arg) => JSON.stringify(arg)).join(", ") + "]",
        ...("env" in server && server.env ? ['env = { ELECTRON_RUN_AS_NODE = "1" }'] : []),
      ].join("\n")
    : JSON.stringify({ mcpServers: { [name]: server } }, null, 2);
}
