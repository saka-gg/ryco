/**
 * What Ryco tells an agent about Computer Use (`ServerSettings.computerInstructions`): built-in
 * text the user can replace or turn off. Sessions get it in their system or developer prompt,
 * never in the user's message. Tool details stay in the tool schemas and `computer_help`.
 */
import type { ComputerInstructionsSettings } from "@ryco/contracts/settings";

/** `cua`: Cua's own tools (Full Access and Auto). `guarded`: Ryco's `computer_*` tools. */
export type ComputerInstructionsVariant = "cua" | "guarded";

const CONSENT =
  "Ask the user first before purchases or payments, deletions, messages or submissions to third parties, account or security changes, installing software, or sharing sensitive data. Leave passwords, Touch ID, system security prompts and credential managers to them. Stop when they cancel or take over. Never use another tool to get around a refusal.";

export const DEFAULT_COMPUTER_INSTRUCTIONS: Readonly<Record<ComputerInstructionsVariant, string>> =
  {
    cua: [
      "## Computer Use",
      "For desktop work, use the Cua tools in the background: list_windows, then get_window_state, then act by element_token. Check the new state before repeating an input.",
      CONSENT,
    ].join("\n"),
    guarded: [
      "## Computer Use",
      'For desktop work, use the computer_* tools: computer_launch_app or computer_list_windows, then computer_get_state, then act by ref and observe again. Work in the background; if input does not reach the app, repeat the call with delivery_mode:"foreground". Never replay an input whose delivery.effect is "dispatched-unknown": inspect first. Before a longer task read computer_help({topic:"workflow"}); for a refusal code, topic "refusals"; for web pages, topic "browser".',
      CONSENT,
    ].join("\n"),
  };

/** The text a Computer Use session gets, or undefined when the user turned it off. */
export function resolveComputerInstructions(
  settings: ComputerInstructionsSettings,
  variant: ComputerInstructionsVariant,
): string | undefined {
  if (!settings.enabled) return undefined;
  return settings[variant].trim() || DEFAULT_COMPUTER_INSTRUCTIONS[variant];
}
