import type { EnvironmentId, ServerConfig, TerminalShells } from "@ryco/contracts";

import { useEnvironmentServerConfigSelector } from "./useChatsAvailability";

const selectTerminalShells = (config: ServerConfig | null): TerminalShells | null =>
  config?.terminalShells ?? null;

/** The shells a node's terminals can start in; null where it offers no choice or is unknown. */
export function useEnvironmentTerminalShells(
  environmentId: EnvironmentId | null | undefined,
): TerminalShells | null {
  return useEnvironmentServerConfigSelector(environmentId, selectTerminalShells);
}
