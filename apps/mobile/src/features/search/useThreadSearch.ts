import { pinnedThreadKeyList } from "@ryco/client-runtime/state/threads/threadPins";
import {
  messageSearchMachines,
  threadSearchGroups,
} from "@ryco/mobile-core/features/search/model/threadSearchModel";
import { useMemo, useState } from "react";

import { usePreferences } from "../../state/preferencesStore";
import { useThreadPins } from "../../state/threadPins";
import { useInboxSource } from "../home/useInboxSource";
import { useInboxMessageSearch } from "../inbox/useInboxMessageSearch";
import type { SearchSourceHook } from "./searchSources";

/** Chats and Messages (`threadSearchGroups`) over the same threads Chats lists. */
export const useThreadSearch: SearchSourceHook = ({ query, scopes }) => {
  // Search is short-lived: the clock that ages "last seen" needs no ticking here.
  const [nowMs] = useState(Date.now);
  const source = useInboxSource(nowMs);
  const { sidebarAutoSettleAfterDays: autoSettleAfterDays } = usePreferences();
  const pins = useThreadPins();
  const { environments } = source;
  const machineIds = useMemo(
    () => messageSearchMachines({ query, scopes, environments }),
    [environments, query, scopes],
  );
  const messages = useInboxMessageSearch(query ?? "", machineIds);

  return useMemo(
    () =>
      threadSearchGroups({
        query,
        scopes,
        messages,
        inbox: {
          ...source,
          autoSettleAfterDays,
          nowMs,
          pinnedThreadKeys: pinnedThreadKeyList(pins),
        },
      }),
    [autoSettleAfterDays, messages, nowMs, pins, query, scopes, source],
  );
};
