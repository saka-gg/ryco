/**
 * Terminals that run a connected app's command (`docs/hub-apps.md`). Their id names the app, so every
 * client can say whose it is: `agent-app-<n>-<name>`. It begins like an agent's terminal, which older
 * clients list without opening or focusing it; an agent itself does not own it.
 *
 * @module appTerminal
 */
import { AGENT_TERMINAL_ID_PREFIX } from "@ryco/contracts/terminal";

export const APP_TERMINAL_ID_PREFIX = `${AGENT_TERMINAL_ID_PREFIX}app-`;
const TERMINAL_ID_MAX_CHARS = 128;
/** Half of a character pair, from a name cut in the middle: `encodeURIComponent` refuses it. */
const LONE_SURROGATE = /\p{Surrogate}/gu;

export const appTerminalId = (number: number, appName: string): string => {
  const prefix = `${APP_TERMINAL_ID_PREFIX}${number}-`;
  let name = appName.trim();
  let encoded = encodeURIComponent(name.replaceAll(LONE_SURROGATE, ""));
  while (prefix.length + encoded.length > TERMINAL_ID_MAX_CHARS) {
    name = name.slice(0, -1);
    encoded = encodeURIComponent(name.replaceAll(LONE_SURROGATE, ""));
  }
  return prefix + encoded;
};

/** Which app's terminal this is, and its number in the thread; null for any other terminal. */
export const appOfTerminal = (
  terminalId: string,
): { readonly number: number; readonly name: string } | null => {
  if (!terminalId.startsWith(APP_TERMINAL_ID_PREFIX)) return null;
  const match = /^(\d{1,6})-(.*)$/u.exec(terminalId.slice(APP_TERMINAL_ID_PREFIX.length));
  if (match === null) return null;
  try {
    return { number: Number(match[1]), name: decodeURIComponent(match[2]!) };
  } catch {
    return null;
  }
};

/** A terminal an agent opened for itself. */
export const isAgentOwnTerminalId = (terminalId: string): boolean =>
  terminalId.startsWith(AGENT_TERMINAL_ID_PREFIX) && appOfTerminal(terminalId) === null;
