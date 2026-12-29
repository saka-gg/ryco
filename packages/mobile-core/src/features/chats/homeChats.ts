import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  isUnarchivedThreadEntry,
  type SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import { pinnedThreadKeyList } from "@ryco/client-runtime/state/threads/threadPins";
import {
  deriveLogicalProjectKey,
  deriveProjectGroupLabel,
} from "@ryco/client-runtime/state/workspace";
import type { ThreadLineage } from "@ryco/contracts/orchestration";
import { isChatProject } from "@ryco/shared/projectKind";

import { derived, subscribeAll } from "../../bridge/source.ts";
import type { Preferences } from "../../preferences/preferences.ts";
import { resolveHomeGroupingMode } from "./model/homeGrouping.ts";
import { buildHomeChat, type HomeChat, type HomeProject } from "./model/homeListModel.ts";
import type { HomeTexts } from "./model/homeWords.ts";
import {
  buildInboxSections,
  createInboxSectionStabilizer,
  type InboxThreadRow,
} from "./model/inboxModel.ts";
import type { ChatsSession } from "./session.ts";
import { workspaceSource, type Workspace } from "./sources.ts";
import { homeTexts } from "./texts.ts";

/** Every chat but the archived ones, each on its own. */
export interface HomeChats {
  readonly workspace: Workspace;
  readonly chats: ReadonlyArray<HomeChat>;
  readonly byKey: ReadonlyMap<string, HomeChat>;
  /** Also of threads the list does not show: a delegated chat finds its parent through them. */
  readonly lineageByKey: ReadonlyMap<string, ThreadLineage | null>;
}

const NO_PROJECT = "no-project";

/** Names the project of a row: one name for the same project on several machines. */
function projectNames(
  projects: Workspace["projects"],
  grouping: Preferences["projectGroupingEnabled"],
  t: HomeTexts,
): (row: InboxThreadRow) => HomeProject {
  const groupingMode = resolveHomeGroupingMode(grouping);
  const members = new Map<string, Array<Workspace["projects"][number]>>();
  for (const project of projects) {
    if (isChatProject(project)) continue;
    const key = deriveLogicalProjectKey(project, { groupingMode });
    const group = members.get(key);
    if (group) group.push(project);
    else members.set(key, [project]);
  }
  const labels = new Map(
    [...members].map(([key, group]) => [
      key,
      deriveProjectGroupLabel({ representative: group[0]!, members: group }),
    ]),
  );
  return ({ project, isChat, projectLabel, environmentId }) => {
    if (project === null) return { key: `${environmentId}:?`, label: t("project.unknown") };
    if (isChat) return { key: NO_PROJECT, label: t("project.none") };
    const key = deriveLogicalProjectKey(project, { groupingMode });
    return { key, label: labels.get(key) ?? projectLabel };
  };
}

/** What the list, the search and the number on the tab read: one build for all of them. */
export function createHomeChats({ core, pins, wokeSeen }: ChatsSession) {
  const { preferences } = core;
  const workspace = workspaceSource(core);
  const stabilize = createInboxSectionStabilizer();
  let built = new Map<string, { thread: SidebarThreadSummary; chat: HomeChat }>();

  const namesOf = derived(
    (input: {
      readonly projects: Workspace["projects"];
      readonly grouping: Preferences["projectGroupingEnabled"];
      readonly t: HomeTexts;
    }) => projectNames(input.projects, input.grouping, input.t),
  );
  const build = derived(
    (input: {
      readonly workspace: Workspace;
      readonly pins: ReturnType<typeof pins.read>;
      readonly wokeSeen: ReturnType<typeof wokeSeen.read>;
      readonly autoSettleAfterDays: Preferences["sidebarAutoSettleAfterDays"];
      readonly nameOf: (row: InboxThreadRow) => HomeProject;
      readonly nowMs: number;
    }): HomeChats => {
      const { nameOf, autoSettleAfterDays } = input;
      const { threads } = input.workspace;
      const keyed = threads.map(
        (thread) =>
          [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread] as const,
      );
      const threadByKey = new Map(
        keyed.flatMap(([key, thread]) =>
          isUnarchivedThreadEntry(thread) ? [[key, thread] as const] : [],
        ),
      );
      const rows = stabilize(
        buildInboxSections({
          ...input.workspace,
          nowMs: input.nowMs,
          wokeSeenAtByThreadKey: input.wokeSeen,
          pinnedThreadKeys: pinnedThreadKeyList(input.pins),
          ...(autoSettleAfterDays === undefined ? {} : { autoSettleAfterDays }),
        }),
      ).flatMap((section) => section.rows);
      const next: typeof built = new Map();
      for (const row of rows) {
        const thread = threadByKey.get(row.key);
        if (thread === undefined) continue;
        const project = nameOf(row);
        const known = built.get(row.key);
        // A chat nothing touched keeps its object, and with it its written row.
        const same =
          known?.thread === thread &&
          known.chat.row === row &&
          known.chat.projectKey === project.key &&
          known.chat.projectLabel === project.label;
        next.set(row.key, same ? known : { thread, chat: buildHomeChat(row, thread, project) });
      }
      built = next;
      const byKey = new Map([...built].map(([key, { chat }]) => [key, chat]));
      return {
        workspace: input.workspace,
        chats: [...byKey.values()],
        byKey,
        lineageByKey: new Map(
          keyed.map(([key, thread]) => [
            key,
            "lineage" in thread ? (thread.lineage ?? null) : null,
          ]),
        ),
      };
    },
  );

  // Read at the clock's own pace, so a store change alone never moves it.
  let nowMs = Date.now();
  return {
    now: () => nowMs,
    tick: () => {
      nowMs = Date.now();
    },
    read: (): HomeChats => {
      const listed = workspace.read();
      const { projectGroupingEnabled, sidebarAutoSettleAfterDays } =
        preferences.getPreferencesSnapshot();
      return build({
        workspace: listed,
        pins: pins.read(),
        wokeSeen: wokeSeen.read(),
        autoSettleAfterDays: sidebarAutoSettleAfterDays,
        nameOf: namesOf({
          projects: listed.projects,
          grouping: projectGroupingEnabled,
          t: homeTexts.read(),
        }),
        nowMs,
      });
    },
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          workspace.subscribe,
          pins.subscribe,
          wokeSeen.subscribe,
          preferences.subscribePreferences,
          homeTexts.subscribe,
        ],
        listener,
      ),
  };
}

export type HomeChatsSource = ReturnType<typeof createHomeChats>;
