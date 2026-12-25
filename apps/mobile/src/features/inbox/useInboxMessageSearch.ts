import {
  createInboxMessageSearch,
  inboxMessageSearchOf,
  type InboxMessageSearch,
} from "@ryco/mobile-core/features/chats/inboxMessageSearch";
import type { EnvironmentId } from "@ryco/contracts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { readEnvironmentApi } from "../../connection/environmentApi";

const splitIds = (key: string) => (key.length > 0 ? (key.split("\n") as EnvironmentId[]) : []);

/** The nodes' message search (`createInboxMessageSearch`) for the query typed now. */
export function useInboxMessageSearch(
  query: string,
  environmentIds: ReadonlyArray<EnvironmentId>,
): InboxMessageSearch {
  const trimmed = query.trim();
  const environmentKey = environmentIds.join("\n");
  const [search] = useState(() => createInboxMessageSearch(readEnvironmentApi));
  const state = useSyncExternalStore(search.subscribe, search.read, search.read);
  useEffect(() => search.ask(trimmed, splitIds(environmentKey)), [search, trimmed, environmentKey]);
  return useMemo(
    () => inboxMessageSearchOf(state, trimmed, splitIds(environmentKey)),
    [state, trimmed, environmentKey],
  );
}
