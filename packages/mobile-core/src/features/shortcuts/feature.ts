import { i18n } from "@ryco/client-runtime/i18n";
import { mobileShortcutsMessages } from "@ryco/client-runtime/i18n/messages/mobileShortcuts";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { appAccessSource } from "../access/source.ts";
import { buildInboxSections } from "../chats/model/inboxModel.ts";
import { lastingThreads } from "../chats/model/lastingThreads.ts";
import { workspaceSource, type Workspace } from "../chats/sources.ts";
import { shortcutsContract } from "./contract.ts";
import { isWorkspaceUnknown, outsideChats } from "./outsideModel.ts";

/** Streamed text changes the store every frame; nobody looks at the Home Screen meanwhile. */
const DELAY_MS = 1_000;

export function shortcutsFeature(core: PhoneCore): Feature {
  const access = appAccessSource(core);
  const workspace = workspaceSource(core);
  const { preferences } = core;
  /** Until the app says so, a title stays inside. */
  const previews = createCell({ shown: false });
  /** Once this run knew the chats, none left means none: their machine was removed. */
  let wasKnown = false;
  const chatsOf = derived(
    (input: {
      readonly workspace: Workspace;
      readonly autoSettleAfterDays: ReturnType<
        typeof preferences.getPreferencesSnapshot
      >["sidebarAutoSettleAfterDays"];
    }) =>
      outsideChats(
        buildInboxSections({
          ...input.workspace,
          threads: lastingThreads(input.workspace.threads),
          ...(input.autoSettleAfterDays === undefined
            ? {}
            : { autoSettleAfterDays: input.autoSettleAfterDays }),
          nowMs: Date.now(),
        }),
      ),
  );

  return implementFeature(shortcutsContract, {
    topics: {
      outside: () => ({
        read: () => {
          const gate = access.read();
          const current = workspace.read();
          const nothing = (status: "locked" | "starting", machines: string[] | null = null) => ({
            state: { status, machines, needsYou: null },
            lists: { chats: [] },
          });
          if (gate === "locked") return nothing("locked");
          // Whether titles may be kept is not known either while the preferences cannot be read.
          const mayKeep =
            preferences.isPreferencesHydrated() && !preferences.arePreferencesUnreadable();
          if (gate !== "unlocked" || !mayKeep) return nothing("starting");
          const keepsTitles = !preferences.isThreadContentTurnedOff();
          if (!wasKnown && isWorkspaceUnknown(current)) {
            return nothing(
              "starting",
              keepsTitles ? current.environments.map(({ environmentId }) => environmentId) : [],
            );
          }
          wasKnown = true;
          const { chats, waiting } = chatsOf({
            workspace: current,
            autoSettleAfterDays: preferences.getPreferencesSnapshot().sidebarAutoSettleAfterDays,
          });
          const t = i18n.translator(i18n.getSnapshot(), mobileShortcutsMessages);
          return {
            state: {
              status: "open" as const,
              machines: null,
              needsYou: waiting && {
                id: waiting.id,
                environmentId: waiting.environmentId,
                path: waiting.path,
                ...(keepsTitles && previews.read().shown
                  ? {
                      title: waiting.title,
                      reason: t(waiting.failed ? "chat.failed" : "chat.needsYou"),
                    }
                  : {
                      title: t(waiting.failed ? "chat.unnamedFailed" : "chat.unnamed"),
                      reason: null,
                    }),
              },
            },
            lists: { chats: keepsTitles ? chats : [] },
          };
        },
        subscribe: (onChange) => {
          let timer: ReturnType<typeof setTimeout> | null = null;
          const stop = subscribeAll(
            [
              // What was private is gone from the Home Screen as soon as the gate locks.
              access.subscribe,
              (changed) => core.settings.sharingMode.subscribe(changed),
              i18n.subscribe,
              previews.subscribe,
              preferences.subscribePreferences,
            ],
            onChange,
          );
          const stopWorkspace = workspace.subscribe(() => {
            timer ??= setTimeout(() => {
              timer = null;
              onChange();
            }, DELAY_MS);
          });
          return () => {
            stop();
            stopWorkspace();
            if (timer !== null) clearTimeout(timer);
          };
        },
      }),
    },
    commands: {
      reportPreviews: async ({ shown }) => {
        previews.write({ shown });
        return {};
      },
    },
  });
}
