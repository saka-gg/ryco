import type { AgentControlSpecialist } from "@ryco/contracts";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

const labels = {
  reviewer: "Review changes and report findings",
  qa: "Test behavior and report failures",
  implementation: "Implement a change and run tests",
} satisfies Record<AgentControlSpecialist, string>;

/**
 * These menu items expand into ordinary editable text. Selecting a preset
 * never invokes a tool, changes the interaction mode or starts a turn.
 */
export function specialistCommands(
  available: boolean,
): Extract<ComposerCommandItem, { type: "slash-command" }>[] {
  return available
    ? (Object.keys(labels) as AgentControlSpecialist[]).map((specialist) => {
        const command = `delegate-${specialist}` as const;
        return {
          id: "slash:" + command,
          type: "slash-command",
          command,
          label: "/" + command,
          description: labels[specialist] + " · Draft a delegation",
          draftText:
            'Delegate one task with ryco_create_threads using specialist "' +
            specialist +
            '" and returnToOrigin enabled. Use focusPaths for any paths I specify. ' +
            labels[specialist] +
            " for ",
        };
      })
    : [];
}
