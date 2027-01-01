/**
 * The command line a connected app asks to run. Apart from `hubAppPrimitives.ts`, which every
 * client's boot reads: only requests and their approvals need it.
 *
 * @module hubAppCommandLine
 */
import * as Schema from "effect/Schema";

export const HUB_APP_COMMAND_MAX_CHARS = 4_000;
/**
 * Control and format characters except newline and tab, whatever else draws nothing (variation
 * selectors, Hangul fillers, the empty Braille pattern), and every space and line break but the
 * plain ones.
 */
const COMMAND_HIDDEN_CHARACTERS = /[^\P{C}\n\t]|\p{Default_Ignorable_Code_Point}|\u2800|[^\P{Z} ]/u;

/**
 * A command line as a person reads it before they approve it: characters that do not show, or that
 * change how the rest shows, could hide what it does.
 */
export const HubAppCommandLine = Schema.String.check(
  Schema.isMaxLength(HUB_APP_COMMAND_MAX_CHARS),
  Schema.makeFilter((command) =>
    command.trim() === ""
      ? "The command is empty."
      : COMMAND_HIDDEN_CHARACTERS.test(command)
        ? "The command has characters that do not show. Write it in plain text."
        : undefined,
  ),
);
