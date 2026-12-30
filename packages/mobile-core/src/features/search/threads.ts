import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { pinnedThreadKeyList } from "@ryco/client-runtime/state/threads/threadPins";

import { derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createInboxMessageSearch, inboxMessageSearchOf } from "../chats/inboxMessageSearch.ts";
import { queuedThreadsSource, workspaceSource } from "../chats/sources.ts";
import type { SearchScope } from "./model/searchModel.ts";
import { messageSearchMachines, threadSearchGroups } from "./model/threadSearchModel.ts";
import type { SearchRequest, SearchSource } from "./source.ts";
import { searchText } from "./texts.ts";

/** Chats and Messages (`threadSearchGroups`) over the threads the Chats tab lists. */
export function openThreadSearch(core: PhoneCore, onChange: () => void): SearchSource {
  const { preferences, threadPins, wokeSeen } = core;
  const workspace = workspaceSource(core);
  const queued = queuedThreadsSource(core);
  const messages = createInboxMessageSearch(core.composer.services.apis.read);
  // Search is short-lived: the time it judges snoozes by needs no ticking here.
  const nowMs = Date.now();

  const machinesOf = derived(messageSearchMachines);
  const messagesOf = derived(
    (input: {
      readonly state: ReturnType<typeof messages.read>;
      readonly query: string;
      readonly machines: ReturnType<typeof messageSearchMachines>;
    }) => inboxMessageSearchOf(input.state, input.query, input.machines),
  );
  const inboxOf = derived(
    (input: {
      readonly workspace: ReturnType<typeof workspace.read>;
      readonly localQueuedThreadIds: ReturnType<typeof queued.read>;
      readonly wokeSeenAtByThreadKey: ReturnType<typeof wokeSeen.read>;
      readonly pins: ReturnType<typeof threadPins.read>;
      readonly autoSettleAfterDays:
        | ReturnType<typeof preferences.getPreferencesSnapshot>["sidebarAutoSettleAfterDays"]
        | undefined;
    }): Parameters<typeof threadSearchGroups>[0]["inbox"] => ({
      ...input.workspace,
      localQueuedThreadIds: input.localQueuedThreadIds,
      wokeSeenAtByThreadKey: input.wokeSeenAtByThreadKey,
      pinnedThreadKeys: pinnedThreadKeyList(input.pins),
      ...(input.autoSettleAfterDays === undefined
        ? {}
        : { autoSettleAfterDays: input.autoSettleAfterDays }),
      nowMs,
    }),
  );
  const groupsOf = derived(threadSearchGroups);

  let request: SearchRequest = { query: null, scopes: new Set<SearchScope>() };
  let asked = "";
  let stopAsking: () => void = () => undefined;
  const machines = () => machinesOf({ ...request, environments: workspace.read().environments });

  const stop = subscribeAll(
    [
      workspace.subscribe,
      queued.subscribe,
      messages.subscribe,
      wokeSeen.subscribe,
      threadPins.subscribe,
      preferences.subscribePreferences,
    ],
    onChange,
  );

  return {
    ask: (next) => {
      request = next;
      const ids = machines();
      const key = JSON.stringify([next.query, ids]);
      if (key === asked) return;
      asked = key;
      stopAsking();
      stopAsking = messages.ask(next.query ?? "", ids);
    },
    read: () =>
      groupsOf({
        t: searchText(),
        format: localeFormatters(i18n.getSnapshot().selection),
        ...request,
        inbox: inboxOf({
          workspace: workspace.read(),
          localQueuedThreadIds: queued.read(),
          wokeSeenAtByThreadKey: wokeSeen.read(),
          pins: threadPins.read(),
          autoSettleAfterDays: preferences.getPreferencesSnapshot().sidebarAutoSettleAfterDays,
        }),
        messages: messagesOf({
          state: messages.read(),
          query: request.query ?? "",
          machines: machines(),
        }),
      }),
    close: () => {
      stop();
      stopAsking();
    },
  };
}
