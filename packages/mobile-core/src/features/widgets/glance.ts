import { hostedHubStore } from "@ryco/client-runtime/authorization";
import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { getQueuedThreadKeys } from "@ryco/client-runtime/state/message-queue";
import { summarizeAgentActivity } from "@ryco/client-runtime/state/threads";

import { derived, every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { buildInboxSections, type BuildInboxInput } from "../chats/model/inboxModel.ts";
import { workspaceSource } from "../chats/sources.ts";
import {
  agentActivityModelName,
  agentActivityThreads,
  isAgentActivityEnvironmentLive,
} from "../notifications/model/agentActivityModel.ts";

/** How often a result's 15 minutes are looked at again, and a card before it goes stale. */
const CLOCK_MS = 60_000;
/** Streamed text changes the store every frame; a card counts chats. */
const DELAY_MS = 250;

/**
 * What the running agents add up to, from the Chats list's own rows and rules, so a card or a
 * widget never disagrees with the list its tap opens. It is worked out only while somebody
 * follows it.
 */
export function agentGlanceSource(core: PhoneCore) {
  const { preferences } = core;
  const workspace = workspaceSource(core);
  const { queueStore } = core.composer.services;
  const queuedKeys = derived(
    ({ queues }: { readonly queues: Parameters<typeof getQueuedThreadKeys>[0] }) =>
      getQueuedThreadKeys(queues),
  );
  let clock = Date.now();
  const build = derived(
    (input: {
      readonly source: ReturnType<typeof workspace.read>;
      readonly queued: BuildInboxInput["localQueuedThreadIds"];
      readonly wokeSeen: BuildInboxInput["wokeSeenAtByThreadKey"];
      readonly settleAfterDays: BuildInboxInput["autoSettleAfterDays"];
      readonly configs: ReturnType<typeof getEnvironmentServerConfigsSnapshot>;
      readonly nowMs: number;
    }) => {
      const { source, nowMs } = input;
      const threads = agentActivityThreads({
        sections: buildInboxSections({
          ...source,
          ...(input.queued === undefined ? {} : { localQueuedThreadIds: input.queued }),
          ...(input.wokeSeen === undefined ? {} : { wokeSeenAtByThreadKey: input.wokeSeen }),
          ...(input.settleAfterDays === undefined
            ? {}
            : { autoSettleAfterDays: input.settleAfterDays }),
          nowMs,
        }),
        threads: source.threads,
        environments: source.environments,
        modelNameOf: (thread) => agentActivityModelName(thread, input.configs),
      });
      return {
        summary: summarizeAgentActivity(threads, nowMs),
        /** False until some machine is live, also one without chats: nobody can say what runs. */
        known: source.environments.some(isAgentActivityEnvironmentLive),
        machines: source.environments.map(({ environmentId }) => environmentId),
      };
    },
  );
  const read = () => ({
    ...build({
      source: workspace.read(),
      queued: queuedKeys({ queues: queueStore.getState().queuesByThreadKey }),
      wokeSeen: core.wokeSeen.read(),
      settleAfterDays: preferences.getPreferencesSnapshot().sidebarAutoSettleAfterDays,
      configs: getEnvironmentServerConfigsSnapshot(),
      nowMs: clock,
    }),
    account: hostedHubStore.getState().account?.id ?? null,
  });
  return {
    /** Hands over the glance now and, at most four times a second, whenever something changed. */
    follow: (listener: (glance: ReturnType<typeof read>) => void): (() => void) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const stop = subscribeAll(
        [
          workspace.subscribe,
          core.wokeSeen.subscribe,
          preferences.subscribePreferences,
          subscribeEnvironmentServerConfigs,
          (changed) => hostedHubStore.subscribe(changed),
          (changed) => queueStore.subscribe(changed),
          (changed) =>
            every(CLOCK_MS)(() => {
              clock = Date.now();
              changed();
            }),
        ],
        () => {
          timer ??= setTimeout(() => {
            timer = null;
            listener(read());
          }, DELAY_MS);
        },
      );
      clock = Date.now();
      listener(read());
      return () => {
        stop();
        if (timer !== null) clearTimeout(timer);
      };
    },
  };
}
