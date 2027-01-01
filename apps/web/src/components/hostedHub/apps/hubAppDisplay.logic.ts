import type { HubAppConnection } from "@ryco/contracts/hub-apps";

import type { HubAppsTranslator } from "../../../hostedHub/hubApps";
import type { LocaleFormatters } from "../../../i18n/formatters";
import { shortAgeOf } from "../HostedNodeDisplay.logic";

const DAY_MS = 86_400_000;

/** Cursor's own sign-in return (`cursor://anysphere.cursor-mcp/…`), the one app scheme the Hub registers. */
export const CURSOR_REDIRECT_HOST = "anysphere.cursor-mcp";
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** The app a sign-in returns to when that is a program on the person's own computer. */
export function appOnThisComputer(host: string): "cursor" | "local" | null {
  if (host === CURSOR_REDIRECT_HOST) return "cursor";
  return LOOPBACK_HOSTS.has(host) ? "local" : null;
}

/** Where the app signs in from, or that it uses a token. The part the Hub can vouch for. */
export function connectionOrigin(
  t: HubAppsTranslator,
  connection: Pick<HubAppConnection, "client" | "kind">,
): string {
  if (connection.kind === "token") return t("common.accessToken");
  const { client } = connection;
  if (client === null) return t("origin.unknown");
  if (client.identityHost !== null) return client.identityHost;
  // Seen later, maybe from another computer than the one it was connected on.
  return appOnThisComputer(client.host) === null ? client.host : t("origin.ownComputer");
}

type DateFormatter = Pick<LocaleFormatters, "date">;

/** "5 min ago", "3 h ago", "2 d ago", then the day: short enough for a narrow column. */
export function ageLabel(
  t: HubAppsTranslator,
  formatters: DateFormatter,
  value: number,
  nowMs: number,
): string {
  const age = shortAgeOf(value, nowMs);
  if (age.unit === "now") return t("age.now");
  if (age.unit === "date") return formatters.date(value, age.thisYear ? "monthDay" : "date");
  return t(`age.${age.unit}`, { count: age.count });
}

/** "Used 5 min ago", or that it was never used, without a precision the Hub does not keep. */
export function lastUsedLabel(
  t: HubAppsTranslator,
  formatters: DateFormatter,
  connection: Pick<HubAppConnection, "lastUsedAt">,
  nowMs: number,
): string {
  return connection.lastUsedAt === null
    ? t("used.never")
    : t("used.when", { when: ageLabel(t, formatters, connection.lastUsedAt, nowMs) });
}

/**
 * That the app stopped working by itself, or `null` while it has not. The Hub
 * keeps an app that signed in for a while longer: signing in again from the app
 * finds its access as it was. A token cannot come back.
 */
export function expiredLabel(
  t: HubAppsTranslator,
  connection: Pick<HubAppConnection, "expiresAt" | "kind">,
  nowMs: number,
): string | null {
  if (connection.expiresAt === null || connection.expiresAt > nowMs) return null;
  return t(connection.kind === "oauth" ? "expiry.signInAgain" : "expiry.expired");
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
  t: HubAppsTranslator,
  connection: Pick<HubAppConnection, "expiresAt" | "kind">,
  nowMs: number,
): HubAppExpiry | null {
  const { expiresAt, kind } = connection;
  if (expiresAt === null) return kind === "token" ? { text: t("expiry.never"), soon: false } : null;
  const expired = expiredLabel(t, connection, nowMs);
  if (expired !== null) return { text: expired, soon: true };
  const count = Math.ceil((expiresAt - nowMs) / DAY_MS);
  const soon = count <= 7;
  if (kind === "oauth") return soon ? { text: t("expiry.daysUnlessUsed", { count }), soon } : null;
  return { text: t("expiry.days", { count }), soon };
}

/** The tools an app can call (`docs/hub-apps.md`, "Tools"). */
const TOOLS = [
  "list_devices",
  "list_projects",
  "list_models",
  "list_threads",
  "read_thread",
  "search_threads",
  "wait_for_threads",
  "read_changes",
  "start_thread",
  "send_message",
  "stop_thread",
  "update_thread",
  "clear_queue",
  "run_command",
  "read_command",
  "stop_command",
  "check_request",
  "add_project",
  "update_project",
] as const;

/**
 * What was asked for; the outcome beside it says how it went. A tool this
 * client predates keeps its own name.
 */
export function toolLabel(t: HubAppsTranslator, tool: string): string {
  const known = TOOLS.find((name) => name === tool);
  return known === undefined ? tool : t(`activity.tool.${known}`);
}
