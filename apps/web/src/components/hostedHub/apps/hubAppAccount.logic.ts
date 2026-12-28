import type { HubAppConnection } from "@ryco/contracts/hub-apps";

/**
 * Which of the assistant's accounts a connection is (`HubAppAccount`). The label
 * is the person's own; a Hub that predates it has neither, and refuses one.
 */

type ConnectionAccount = Pick<HubAppConnection, "account">;

/**
 * Whether this Hub keeps account labels, as far as its answers show: one
 * without them leaves `account` out of every connection. An account without any
 * connection says nothing either way, and the page comes from its Hub.
 */
export function keepsAccountLabels(connections: ReadonlyArray<ConnectionAccount>): boolean {
  return (
    connections.length === 0 || connections.some((connection) => connection.account !== undefined)
  );
}

/**
 * What to send for a label as it now reads: nothing when it is the saved one,
 * and `null` where one was taken away.
 */
export function accountLabelChange(
  draft: string,
  saved: string | null,
): { readonly accountLabel?: string | null } {
  const label = draft.trim();
  if (label === (saved ?? "")) return {};
  return { accountLabel: label === "" ? null : label };
}
