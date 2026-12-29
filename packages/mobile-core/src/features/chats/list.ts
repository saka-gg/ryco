import { hostedHubStore } from "@ryco/client-runtime/authorization";
import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { scopedProjectKey, scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { selectEnvironmentShellLive, useStore } from "@ryco/client-runtime/state/threads";
import { pinnedThreadKeyList } from "@ryco/client-runtime/state/threads/threadPins";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { excludeChatProjects } from "@ryco/shared/projectKind";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, every, subscribeAll } from "../../bridge/source.ts";
import { subscribeMobileNativeE2eeEnrollment } from "../../hostedHub/e2eeEnrollment.ts";
import { subscribeHubLaunchState } from "../../hostedHub/retainedSessionAccess.ts";
import { isAwaitingHubMachines, settledHubNodes } from "../hub/hubMachines.ts";
import type { Preferences } from "../../preferences/preferences.ts";
import type { chatsContract } from "./contract.ts";
import { countArchivedThreads } from "./model/archivedThreadsModel.ts";
import { buildChatsFilterChips, buildChatsSections } from "./model/chatsListModel.ts";
import { chatsHasScope, chatsListKey } from "./model/chatsState.ts";
import { resolveHomeGroupingMode } from "./model/homeGrouping.ts";
import { HOME_PREFETCH_TOP_ROWS } from "./model/homeThreadPrefetchModel.ts";
import { nestDelegatedInboxRows } from "./model/inboxDelegationModel.ts";
import { flattenInboxSections, inboxThreadAtPosition } from "./model/inboxListModel.ts";
import {
  buildInboxSections,
  createInboxSectionStabilizer,
  INBOX_EMPTY_COPY,
  resolveInboxEmptyState,
  type InboxEmptyState,
  type InboxSection,
  type InboxThreadRow,
} from "./model/inboxModel.ts";
import { resolveSnoozeMenuPresets } from "./model/inboxRowActions.ts";
import { buildMachinePickerModel } from "./model/machinePickerModel.ts";
import {
  buildNeedsVerificationRows,
  LOCKED_HISTORY_WARNING,
  NEEDS_VERIFICATION_TITLE,
} from "./model/needsVerificationModel.ts";
import { buildProjectRows, projectsEmptyCopy } from "./model/projectsModel.ts";
import { createRowWriter, wireProject, type RowContext } from "./rows.ts";
import type { ChatsSession, ChatsView } from "./session.ts";
import {
  connectionSource,
  machineFactsSource,
  workspaceSource,
  type MachineFactsOf,
  type Workspace,
} from "./sources.ts";

type ListTopic = (typeof chatsContract)["topics"]["list"];
type ListValue = TopicValue<ListTopic>;

/** Snoozes end, threads auto-settle, limits lift and ages grow with time alone. */
const CLOCK_MS = 30_000;

const LOADING_MACHINES = { label: "Loading machines...", busy: true, canRetry: false };
const EMPTY_ACTIONS = {
  "connect-node": "connect-node",
  "add-project": "show-projects",
  "new-task": "show-projects",
  "clear-filter": "clear-filter",
} as const satisfies Record<Exclude<InboxEmptyState, null>, string>;

interface ListInput extends Record<string, unknown> {
  readonly workspace: Workspace;
  readonly hydrated: boolean;
  /** The Hub may still list a machine. */
  readonly awaitingHub: boolean;
  readonly needsVerification: ListValue["state"]["needsVerification"];
  readonly view: ChatsView;
  readonly pins: ReturnType<ChatsSession["pins"]["read"]>;
  readonly wokeSeen: ReturnType<ChatsSession["wokeSeen"]["read"]>;
  readonly projectGroupingEnabled: Preferences["projectGroupingEnabled"];
  readonly autoSettleAfterDays: Preferences["sidebarAutoSettleAfterDays"];
  readonly factsOf: MachineFactsOf;
  readonly configs: ReturnType<typeof getEnvironmentServerConfigsSnapshot>;
  readonly reconnecting: ReadonlySet<EnvironmentId>;
  readonly noticeLabel: string | null;
  readonly noticeBusy: boolean;
  readonly noticeCanRetry: boolean;
  readonly nowMs: number;
}

/** The tab's list, with the rows a command names by id. */
export function createChatsList(session: ChatsSession) {
  const { core, view, focused, pins, wokeSeen, prefetch } = session;
  const { catalog } = core.registry;
  const { appLifecycle } = core.platform;
  const { preferences } = core;
  const workspace = workspaceSource(core);
  const facts = machineFactsSource(core);
  const connection = connectionSource(core);
  const stabilizeSections = createInboxSectionStabilizer();
  const writeRows = createRowWriter();

  const sectionsOf = derived(
    (
      input: Pick<
        ListInput,
        "workspace" | "pins" | "wokeSeen" | "nowMs" | "autoSettleAfterDays"
      > & {
        readonly chats: ChatsView["chats"];
      },
    ) =>
      input.chats.filter === "by-project"
        ? []
        : stabilizeSections(
            buildInboxSections({
              ...input.workspace,
              nodeScope: input.chats.nodeScope,
              projectScope: input.chats.projectScope,
              nowMs: input.nowMs,
              wokeSeenAtByThreadKey: input.wokeSeen,
              pinnedThreadKeys: pinnedThreadKeyList(input.pins),
              ...(input.autoSettleAfterDays === undefined
                ? {}
                : { autoSettleAfterDays: input.autoSettleAfterDays }),
            }),
          ),
  );
  const listingOf = derived(
    (input: {
      readonly sections: ReadonlyArray<InboxSection>;
      readonly threads: Workspace["threads"];
      readonly filter: ChatsView["chats"]["filter"];
    }) => ({
      // The Swift list has no work groups yet, so All folds delegated children like the other
      // chips. `buildChatsListing`, which the Expo app uses, puts the groups in.
      sections: nestDelegatedInboxRows(
        buildChatsSections(input.sections, input.filter),
        // Every thread's lineage, so a delegated child finds its host through
        // ancestors the list does not show.
        new Map(
          input.threads.map((thread) => [
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
            "lineage" in thread ? thread.lineage : null,
          ]),
        ),
      ),
      chips: buildChatsFilterChips(input.sections, input.filter),
    }),
  );

  let rowsById: ReadonlyMap<string, InboxThreadRow> = new Map();
  let topRows: ReadonlyArray<InboxThreadRow> = [];
  let items: ReturnType<typeof flattenInboxSections> = [];

  const build = derived((input: ListInput): ListValue => {
    const { chats, openHosts, openShelves, settledVisibleCount } = input.view;
    const { environments, projects, worktrees, threads } = input.workspace;
    const byProject = chats.filter === "by-project";
    const { sections, chips } = listingOf({
      sections: sectionsOf({
        workspace: input.workspace,
        pins: input.pins,
        wokeSeen: input.wokeSeen,
        nowMs: input.nowMs,
        autoSettleAfterDays: input.autoSettleAfterDays,
        chats,
      }),
      threads,
      filter: chats.filter,
    });
    const listed = sections.flatMap((section) => section.rows);
    topRows = listed.slice(0, HOME_PREFETCH_TOP_ROWS);
    rowsById = new Map(
      listed.flatMap((row) => [row, ...(row.delegatedChildren ?? [])]).map((row) => [row.key, row]),
    );

    const environmentById = new Map(
      environments.map((environment) => [environment.environmentId as string, environment]),
    );
    const context: RowContext = {
      presets: resolveSnoozeMenuPresets(new Date(input.nowMs)),
      factsOf: input.factsOf,
      readsIcons: (id) =>
        ["connected", "read-only"].includes(environmentById.get(id)?.connectionState ?? "") &&
        input.configs.get(EnvironmentId.make(id))?.environment.capabilities.projectIcons === true,
    };
    items = flattenInboxSections({
      sections,
      settledOpen: openShelves.has("settled"),
      snoozedOpen: openShelves.has("snoozed"),
      hiddenOpen: openShelves.has("hidden"),
      settledVisibleCount,
      openDelegatedHostKeys: openHosts,
    });
    const { rows, actionSets } = writeRows(items, context);
    const projectRows = byProject
      ? buildProjectRows({
          projects,
          worktrees,
          threads,
          environments,
          nodeScope: chats.nodeScope,
          groupingMode: resolveHomeGroupingMode(input.projectGroupingEnabled),
        }).map((row) => wireProject(row, context))
      : [];

    const picker = buildMachinePickerModel({
      environments,
      selected: chats.nodeScope,
      factsOf: input.factsOf,
      now: input.nowMs,
      reconnecting: input.reconnecting,
    });
    // Machines at hand are listed; only a phone without one waits for the Hub's.
    const awaitingMachines = environments.length === 0 && input.awaitingHub;
    const loading =
      !input.hydrated ||
      awaitingMachines ||
      environments.some(
        (environment) =>
          !environment.shellCurrent &&
          (environment.connectionState === "connected" ||
            environment.connectionState === "read-only" ||
            environment.connectionState === "reconnecting"),
      );
    const taskProjects = excludeChatProjects(projects);
    const emptyState = (): ListValue["state"]["emptyState"] => {
      // A list on its way is not an empty one.
      if (loading && threads.length === 0 && projects.length === 0) return null;
      if (byProject) {
        if (projectRows.length > 0) return null;
        const hasMachines = environments.length > 0;
        return {
          action: hasMachines ? "add-project" : "connect-node",
          ...projectsEmptyCopy(hasMachines),
        };
      }
      if (rows.length > 0) return null;
      const empty = resolveInboxEmptyState({
        environmentCount: environments.length,
        projectCount: taskProjects.length,
        threadCount: threads.filter((thread) => thread.archivedAt === null).length,
        hasFilter: chatsHasScope(chats) || chats.filter !== "all",
      });
      return empty === null ? null : { action: EMPTY_ACTIONS[empty], ...INBOX_EMPTY_COPY[empty] };
    };

    return {
      state: {
        loading,
        listKey: chatsListKey(chats),
        filter: chats.filter,
        chips: chips.map(({ filter, label, count, accessibilityLabel }) => ({
          filter,
          label,
          count,
          accessibilityLabel,
        })),
        machines: picker.rows.map((row) => ({
          id: row.environmentId,
          label: row.label,
          kind: input.factsOf(row.environmentId, row.label).kind,
          tone: row.tone,
          status: row.status,
          detail: row.detail,
        })),
        machinesStatus: picker.allStatus,
        machinesDetail: picker.allDetail,
        selectedMachineId: chats.nodeScope,
        projectChoices: taskProjects
          .filter(
            (project) => chats.nodeScope === null || project.environmentId === chats.nodeScope,
          )
          .map((project) => ({
            id: scopedProjectKey({ environmentId: project.environmentId, projectId: project.id }),
            title: project.name,
          })),
        selectedProjectId: chats.projectScope,
        connection:
          input.noticeLabel !== null
            ? {
                label: input.noticeLabel,
                busy: input.noticeBusy,
                canRetry: input.noticeCanRetry,
              }
            : awaitingMachines
              ? LOADING_MACHINES
              : null,
        needsVerification: input.needsVerification,
        actionSets,
        pinnedCount: sections.find((section) => section.key === "pinned")?.rows.length ?? 0,
        archivedCount: countArchivedThreads(threads, chats.nodeScope),
        emptyState: emptyState(),
      },
      lists: { rows, projects: projectRows },
    };
  });

  const needsVerificationOf = derived(
    (input: {
      readonly nodes: ReturnType<typeof settledHubNodes>;
      readonly trustByEnvironmentId: ReturnType<typeof core.hub.trust.read>;
    }): ListValue["state"]["needsVerification"] => {
      const machines = buildNeedsVerificationRows(input);
      if (machines.length === 0) return null;
      return {
        title: NEEDS_VERIFICATION_TITLE,
        machines: machines.map(({ nodeId, environmentId, label, detail, lockedHistory }) => ({
          nodeId,
          environmentId,
          label,
          detail,
          warning: lockedHistory ? LOCKED_HISTORY_WARNING : null,
          accessibilityLabel: `Verify ${label}`,
        })),
      };
    },
  );

  // Read at the clock's own pace, so a store change alone never moves it.
  let nowMs = Date.now();
  let subscribers = 0;
  let warmed = "";

  const read = (): ListValue => {
    const listed = workspace.read();
    const { notice, reconnecting } = connection.read(listed.environments);
    const { projectGroupingEnabled, sidebarAutoSettleAfterDays } =
      preferences.getPreferencesSnapshot();
    const trust = core.hub.trust.read();
    return build({
      workspace: listed,
      awaitingHub: isAwaitingHubMachines(trust),
      needsVerification: needsVerificationOf({
        nodes: settledHubNodes(trust),
        trustByEnvironmentId: trust,
      }),
      hydrated: catalog.hasHydrated() && preferences.isPreferencesHydrated(),
      view: view.read(),
      pins: pins.read(),
      wokeSeen: wokeSeen.read(),
      projectGroupingEnabled,
      autoSettleAfterDays: sidebarAutoSettleAfterDays,
      factsOf: facts.read(),
      configs: getEnvironmentServerConfigsSnapshot(),
      reconnecting,
      noticeLabel: notice?.label ?? null,
      noticeBusy: notice?.busy ?? false,
      noticeCanRetry: notice?.canRetry ?? false,
      nowMs,
    });
  };

  /** Fetches the top chats once the tab has been in front and still for a moment. */
  const warmTopRows = () => {
    if (subscribers === 0 || !focused.read() || !appLifecycle.isForeground()) return;
    const state = useStore.getState();
    const { environments } = workspace.read();
    const wanted = JSON.stringify([
      topRows.map((row) => row.key),
      environments.map((environment) => [
        environment.environmentId,
        environment.mutationReady === true,
        selectEnvironmentShellLive(state, environment.environmentId),
      ]),
    ]);
    // The same rows on machines as ready as before must not restart the wait.
    if (wanted === warmed) return;
    warmed = wanted;
    prefetch.show(topRows.map((row) => scopeThreadRef(row.environmentId, row.threadId)));
  };

  const source: TopicSource<ListTopic> = {
    read: () => {
      const value = read();
      warmTopRows();
      return value;
    },
    subscribe: (onChange) => {
      subscribers += 1;
      const tick = () => {
        nowMs = Date.now();
        onChange();
      };
      // The clock only runs, and every Hub machine is only asked for, while the tab is in front.
      const inFront = () => {
        const stopClock = every(CLOCK_MS)(tick);
        const releaseMachines = core.hub.retainWorkspace();
        return () => {
          stopClock();
          releaseMachines();
        };
      };
      let leaveFront = focused.read() ? inFront() : null;
      const onFocus = () => {
        leaveFront?.();
        leaveFront = focused.read() ? inFront() : null;
        if (focused.read()) tick();
        else {
          warmed = "";
          prefetch.blur();
        }
      };
      const stop = subscribeAll(
        [
          workspace.subscribe,
          facts.subscribe,
          connection.subscribe,
          catalog.subscribeHydration,
          (changed) => hostedHubStore.subscribe(changed),
          subscribeHubLaunchState,
          subscribeMobileNativeE2eeEnrollment,
          view.subscribe,
          pins.subscribe,
          wokeSeen.subscribe,
          preferences.subscribePreferences,
          subscribeEnvironmentServerConfigs,
        ],
        onChange,
      );
      const stopFocus = focused.subscribe(onFocus);
      const stopLifecycle = appLifecycle.subscribe((event) => {
        if (event === "background") {
          warmed = "";
          prefetch.background();
        } else if (event === "foreground") tick();
      });
      return () => {
        subscribers -= 1;
        stop();
        stopFocus();
        leaveFront?.();
        stopLifecycle();
        if (subscribers === 0) {
          warmed = "";
          prefetch.dispose();
        }
      };
    },
  };

  return {
    /** For a new subscription, whose first read is as of now. */
    source: () => {
      nowMs = Date.now();
      return source;
    },
    /** The row as it is now; undefined once it is not listed any more. */
    row: (id: string): InboxThreadRow | undefined => {
      read();
      return rowsById.get(id);
    },
    /** The chat at this place of the list as it is shown, from 0; null past its end. */
    rowAt: (position: number): InboxThreadRow | null => {
      read();
      return inboxThreadAtPosition(items, position);
    },
  };
}
