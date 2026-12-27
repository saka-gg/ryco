import type { HubAppActivityEntry, HubAppConnection } from "@ryco/contracts/hub-apps";

import { formatEpoch, shortAge } from "../HostedNodeDisplay.logic";

const DAY_MS = 86_400_000;

/** Cursor's own sign-in return (`cursor://anysphere.cursor-mcp/…`), the one app scheme the Hub registers. */
export const CURSOR_REDIRECT_HOST = "anysphere.cursor-mcp";
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** The app a sign-in returns to when that is a program on the person's own computer, in words. */
export function appOnThisComputer(host: string): string | null {
  if (host === CURSOR_REDIRECT_HOST) return "the Cursor app on this computer";
  return LOOPBACK_HOSTS.has(host) ? "an app on this computer" : null;
}

/** Where the app signs in from, or that it uses a token. The part the Hub can vouch for. */
export function connectionOrigin(connection: Pick<HubAppConnection, "client" | "kind">): string {
  if (connection.kind === "token") return "Access token";
  const { client } = connection;
  if (client === null) return "Unknown website";
  if (client.identityHost !== null) return client.identityHost;
  // Seen later, maybe from another computer than the one it was connected on.
  return appOnThisComputer(client.host) === null ? client.host : "On a computer of yours";
}

/** "Used 5 min ago", or that it was never used, without a precision the Hub does not keep. */
export function lastUsedLabel(
  connection: Pick<HubAppConnection, "lastUsedAt">,
  nowMs: number,
): string {
  return connection.lastUsedAt === null
    ? "Not used yet"
    : `Used ${shortAge(connection.lastUsedAt, nowMs)}`;
}

/**
 * That the app stopped working by itself, or `null` while it has not. The Hub
 * keeps an app that signed in for a while longer: signing in again from the app
 * finds its access as it was. A token cannot come back.
 */
export function expiredLabel(
  connection: Pick<HubAppConnection, "expiresAt" | "kind">,
  nowMs: number,
): string | null {
  if (connection.expiresAt === null || connection.expiresAt > nowMs) return null;
  return connection.kind === "oauth" ? "Needs a new sign-in" : "Expired";
}

export interface HubAppExpiry {
  readonly text: string;
  /** It ends within a week, or already has. */
  readonly soon: boolean;
}

/**
 * When the app stops working, or `null` while that is nothing to act on: an app
 * that signed in renews itself each time it is used, so only its last week is
 * worth a line. A token's date is always shown; nothing renews it.
 */
export function expiryLabel(
  connection: Pick<HubAppConnection, "expiresAt" | "kind">,
  nowMs: number,
): HubAppExpiry | null {
  const { expiresAt, kind } = connection;
  if (expiresAt === null) return kind === "token" ? { text: "Never expires", soon: false } : null;
  const expired = expiredLabel(connection, nowMs);
  if (expired !== null) return { text: expired, soon: true };
  const days = Math.ceil((expiresAt - nowMs) / DAY_MS);
  if (days <= 7) {
    const text = days === 1 ? "Expires within a day" : `Expires in ${String(days)} days`;
    return { text: kind === "oauth" ? `${text} unless it is used` : text, soon: true };
  }
  return kind === "oauth" ? null : { text: `Expires in ${String(days)} days`, soon: false };
}

/** Tool names as what was asked for; the outcome says how it went (`docs/hub-apps.md`, "Tools"). */
const TOOL_LABELS: Readonly<Record<string, string>> = {
  list_devices: "List devices",
  list_projects: "List projects",
  list_models: "List models",
  list_threads: "List threads",
  read_thread: "Read a thread",
  search_threads: "Search threads",
  wait_for_threads: "Wait for threads",
  read_changes: "Read code changes",
  start_thread: "Start a thread",
  send_message: "Send a message",
  stop_thread: "Stop a thread",
  update_thread: "Change a thread",
  check_request: "Check a request",
  add_project: "Add a project",
  update_project: "Change a project",
};

/** What was asked for; a tool this client predates keeps its own name. */
export function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] ?? tool;
}

export const ACTIVITY_OUTCOME_LABELS: Readonly<Record<HubAppActivityEntry["outcome"], string>> = {
  ok: "Done",
  waiting: "Waits for you",
  refused: "Refused",
  failed: "Failed",
};

/** The exact time behind a relative one, for its tooltip. */
export function exactTime(at: number): string | undefined {
  return formatEpoch(at) ?? undefined;
}
