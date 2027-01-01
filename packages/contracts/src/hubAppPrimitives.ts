/**
 * The parts of connected apps (`hubApps.ts`, which re-exports these) that every client's boot
 * reads: the node's setting, an integration's origin, the relay frames and the Hub's addresses.
 * Everything else about apps loads with the pages that show them.
 *
 * @module hubAppPrimitives
 */
import * as Schema from "effect/Schema";

/** Where the Hub serves MCP. The same address for every app and every node of an account. */
export const HUB_APPS_MCP_PATH = "/mcp";
/** The Hub page an app's sign-in opens; it takes the authorization request as `?request=`. */
export const HUB_APPS_CONNECT_PATHNAME = "/connect";
/**
 * Where the Hub sends the browser for that page. It answers the app's document, which then shows
 * itself as `/connect`: a service worker of an older client answers `/connect` with the app it
 * cached, which has no such page, while every version leaves `/api` to the Hub.
 */
export const HUB_APPS_CONNECT_ENTRY_PATH = "/api/oauth/connect";

/**
 * Whether a change an app asks for runs at once (`none`) or waits for a person to approve it in
 * Ryco on the device (`device`). A node may ask for approvals whatever the connection says.
 */
export const HubAppApprovals = Schema.Literals(["none", "device"]);
export type HubAppApprovals = typeof HubAppApprovals.Type;

/**
 * Whether connected apps may run commands on a node, its own word: not at all, each after a person
 * approved it, or at once where nothing else asks first.
 */
export const HubAppCommands = Schema.Literals(["off", "ask", "run"]);
export type HubAppCommands = typeof HubAppCommands.Type;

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

export const HubAppConnectionId = Schema.String.check(Schema.isPattern(/^hac_[A-Za-z0-9_-]{22}$/u));
export type HubAppConnectionId = typeof HubAppConnectionId.Type;

/** An assistant the Hub recognizes from where its sign-in returns to, never from its name. */
export const HubAppBrand = Schema.Literals(["claude", "chatgpt", "cursor", "vscode"]);
export type HubAppBrand = typeof HubAppBrand.Type;
