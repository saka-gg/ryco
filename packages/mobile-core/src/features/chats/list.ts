import { hostedHubStore } from "@ryco/client-runtime/authorization";
import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  selectEnvironmentShellLive,
  selectThreadLiveDetailLoaded,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { excludeChatProjects } from "@ryco/shared/projectKind";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, every, subscribeAll } from "../../bridge/source.ts";
import { readEnvironmentMutationReady } from "../../connection/environmentMutationReady.ts";
import { subscribeMobileNativeE2eeEnrollment } from "../../hostedHub/e2eeEnrollment.ts";
import { subscribeHubLaunchState } from "../../hostedHub/retainedSessionAccess.ts";
import { isAwaitingHubMachines, settledHubNodes } from "../hub/hubMachines.ts";
import type { chatsContract } from "./contract.ts";
import { createHomeChats, type HomeChats } from "./homeChats.ts";
import { homeMachinesSource, type HomeMachines } from "./homeMachines.ts";
import { countArchivedThreads } from "./model/archivedThreadsModel.ts";
import { CHATS_FILTERS, type ChatsFilter } from "./model/chatsListModel.ts";
import { chatsListKey } from "./model/chatsState.ts";
import {
  buildHomeSections,
  homeItems,
  isWaiting,
  listedChats,
  nestHomeChats,
  searchHomeChats,
  type HomeChat,
  type HomeItem,
  type HomeSections,
} from "./model/homeListModel.ts";
import { chatFacts, type RowRequest } from "./model/homeRowModel.ts";
import type { HomeTexts } from "./model/homeWords.ts";
import {
  connectionText,
  homeLine,
  homeMachineControl,
  homeMachinePicker,
  type HomeLine,
  type ReportedProviders,
} from "./model/homeStatusModel.ts";
import { HOME_PREFETCH_TOP_ROWS } from "./model/homeThreadPrefetchModel.ts";
import type { InboxThreadRow } from "./model/inboxModel.ts";
import { resolveSnoozeMenuPresets } from "./model/inboxRowActions.ts";
import { buildNeedsVerificationRows } from "./model/needsVerificationModel.ts";
import { createRequestTexts } from "./requestText.ts";
import { createRowWriter, rowActions, type RowContext, type RowFacts } from "./rows.ts";
import type { ChatsSession, ChatsView } from "./session.ts";
import { homeTexts } from "./texts.ts";

type Topics = (typeof chatsContract)["topics"];
type ListValue = TopicValue<Topics["list"]>;
type ListState = ListValue["state"];
type Configs = ReturnType<typeof getEnvironmentServerConfigsSnapshot>;

/** Snoozes end, threads auto-settle, limits lift and ages grow with time alone. */
const CLOCK_MS = 30_000;

const CHIP_LABEL = {
  all: "chip.all",
  "needs-you": "chip.needsYou",
  working: "chip.working",
  done: "chip.done",
  "by-project": "chip.byProject",
} as const satisfies Record<ChatsFilter, string>;

const NO_REQUEST: RowRequest = { text: null, loading: false };
const wordsOf = (t: HomeTexts): ListState["words"] => ({
  filters: t("words.filters"),
  search: t("words.search"),
  searchPrompt: t("words.searchPrompt"),
  clearSearch: t("words.clearSearch"),
  holdForMore: t("words.holdForMore"),
  cancelSearch: t("words.cancel"),
  searchEverything: t("words.searchEverything"),
  newTask: t("words.newTask"),
  newTaskDetail: t("words.newTaskDetail"),
  newChat: t("words.newChat"),
  newChatDetail: t("words.newChatDetail"),
  automations: t("words.automations"),
  automationsDetail: t("words.automationsDetail"),
  snoozeUntil: t("snooze.until"),
  showDetails: t("words.showDetails"),
  expanded: t("words.expanded"),
  collapsed: t("words.collapsed"),
});

const TRUST_LABEL = {
  "identity-conflict": "verify.identityChanged",
  unknown: "verify.unavailable",
} as const;
const ROLE_LABEL = {
  viewer: "verify.viewer",
  operator: "verify.operator",
  owner: "verify.owner",
} as const;

/** What every row of a list says the same way. */
function rowFacts(
  machines: HomeMachines,
  nowMs: number,
  query: string,
  requestOf: (chat: HomeChat) => RowRequest,
): (chat: HomeChat) => RowFacts {
  // While all are away, or there is one, the machine control says it for every row.
  const namesMachine = machines.all.length > 1 && machines.away.size < machines.all.length;
  return (chat) => {
    const state = machines.byId.get(chat.row.environmentId)?.state;
    const away = machines.away.has(chat.row.environmentId) && state !== "online" && state;
    return { nowMs, query, away: away || null, namesMachine, request: requestOf(chat) };
  };
}

/** The Chats tab, its search and the number on it, with the chats a command names by id. */
export function createChatsList(session: ChatsSession) {
  const { core, view, focused, checking, waits, prefetch } = session;
  const { catalog } = core.registry;
  const { appLifecycle } = core.platform;
  const { preferences } = core;
  const home = createHomeChats(session);
  const reach = homeMachinesSource(core);
  const requestTexts = createRequestTexts();
  const writeRows = createRowWriter();

  const readsIconsOf =
    (machines: HomeMachines, configs: Configs): RowContext["readsIcons"] =>
    (id) =>
      machines.byId.get(id)?.state === "online" &&
      configs.get(EnvironmentId.make(id))?.environment.capabilities.projectIcons === true;

  /** The choices that still name something: a machine or project that is gone must not empty the list. */
  const scopeOf = derived(
    (input: {
      readonly chats: ChatsView["chats"];
      readonly environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
      readonly listed: ReadonlyArray<HomeChat>;
    }): ChatsView["chats"] => {
      const { chats } = input;
      const hasMachine = input.environments.some(
        ({ environmentId }) => environmentId === chats.nodeScope,
      );
      const hasProject = input.listed.some(({ projectKey }) => projectKey === chats.projectScope);
      return (chats.nodeScope === null || hasMachine) && (chats.projectScope === null || hasProject)
        ? chats
        : {
            ...chats,
            nodeScope: hasMachine ? chats.nodeScope : null,
            projectScope: hasProject ? chats.projectScope : null,
          };
    },
  );
  const viewOf = derived(
    ({ view, chats }: { readonly view: ChatsView; readonly chats: ChatsView["chats"] }) =>
      view.chats === chats ? view : { ...view, chats },
  );
  const sectionsOf = derived(
    (input: {
      readonly home: HomeChats;
      readonly nodeScope: string | null;
      readonly projectScope: string | null;
    }): { readonly onMachine: HomeSections; readonly shown: HomeSections } => {
      const onMachine = input.home.chats.filter(
        ({ row }) => input.nodeScope === null || row.environmentId === input.nodeScope,
      );
      const sections = (chats: ReadonlyArray<HomeChat>) =>
        buildHomeSections(nestHomeChats(chats, input.home.lineageByKey));
      const all = sections(onMachine);
      return {
        onMachine: all,
        shown:
          input.projectScope === null
            ? all
            : sections(onMachine.filter((chat) => chat.projectKey === input.projectScope)),
      };
    },
  );
  const itemsOf = derived(
    (input: {
      readonly home: HomeChats;
      readonly sections: HomeSections;
      readonly view: ChatsView;
      readonly workingFolded: boolean;
      readonly archivedCount: number;
      readonly t: HomeTexts;
    }): ReadonlyArray<HomeItem> =>
      homeItems({
        ...input.view,
        sections: input.sections,
        filter: input.view.chats.filter,
        outside: input.home.chats.filter(isWaiting).length - input.sections.needsYou.length,
        workingFolded: input.workingFolded,
        archivedCount: input.archivedCount,
        t: input.t,
      }),
  );
  /** The first chats of the list, those that wait before the others: they are loaded ahead. */
  const topOf = derived((input: { readonly items: ReadonlyArray<HomeItem> }) => {
    const listed = input.items.flatMap((item) => (item.kind === "chat" ? [item.chat] : []));
    return [...listed.filter(isWaiting), ...listed.filter((chat) => !isWaiting(chat))].slice(
      0,
      HOME_PREFETCH_TOP_ROWS,
    );
  });
  const lineOf = derived(
    (input: {
      readonly machines: HomeMachines;
      readonly selected: EnvironmentId | null;
      readonly checking: boolean;
      readonly phoneOffline: boolean;
      readonly stopped: string | null;
      readonly noticeLabel: string | null;
      readonly noticeCanRetry: boolean;
      readonly configs: Configs;
      readonly nowMs: number;
      readonly t: HomeTexts;
    }): HomeLine | null => {
      const { machines, selected } = input;
      return homeLine({
        ...input,
        machines: machines.all,
        lost: machines.lost,
        notice:
          input.noticeLabel === null
            ? null
            : { label: input.noticeLabel, canRetry: input.noticeCanRetry },
        reported: machines.all.flatMap(({ id, label, state }): ReadonlyArray<ReportedProviders> => {
          const config = input.configs.get(id);
          if (config === undefined || (selected !== null && id !== selected)) return [];
          return [
            {
              environmentId: id,
              label,
              connected: state === "online",
              providers: config.providers,
            },
          ];
        }),
      });
    },
  );

  const build = derived(
    (input: {
      readonly home: HomeChats;
      readonly onMachine: HomeSections;
      readonly shown: HomeSections;
      readonly items: ReadonlyArray<HomeItem>;
      readonly top: ReadonlyArray<HomeChat>;
      readonly texts: ReadonlyMap<string, string>;
      /** The waiting chats whose request is on its way. */
      readonly loadingRequests: ReadonlySet<string>;
      readonly machines: HomeMachines;
      readonly line: HomeLine | null;
      readonly loading: boolean;
      readonly needsVerification: ListState["needsVerification"];
      readonly view: ChatsView;
      readonly configs: Configs;
      readonly nowMs: number;
      readonly t: HomeTexts;
    }): ListValue => {
      const { machines, onMachine, shown, t } = input;
      const { chats } = input.view;
      const { workspace } = input.home;
      const empty = input.home.chats.length === 0;
      const { rows, actionSets } = writeRows(
        empty ? input.items.filter(({ kind }) => kind === "archived") : input.items,
        {
          t,
          presets: resolveSnoozeMenuPresets(new Date(input.nowMs)),
          factsOf: rowFacts(machines, input.nowMs, "", ({ key }) => {
            const text = input.texts.get(key);
            if (text !== undefined) return { text, loading: false };
            return input.loadingRequests.has(key) ? { text: null, loading: true } : NO_REQUEST;
          }),
          readsIcons: readsIconsOf(machines, input.configs),
        },
      );

      const count = (filter: ChatsFilter) => {
        const counted =
          filter === "needs-you"
            ? shown.needsYou.length
            : filter === "working"
              ? shown.working.length
              : 0;
        return counted === 0 ? null : counted;
      };
      const projects = new Map<string, { title: string; count: number; isChat: boolean }>();
      for (const chat of input.home.chats) {
        // The chosen one stays in the menu when nothing of it is left.
        if (chat.projectKey !== chats.projectScope) continue;
        projects.set(chat.projectKey, {
          title: chat.projectLabel,
          count: 0,
          isChat: chat.row.isChat,
        });
      }
      for (const chat of listedChats(onMachine)) {
        const known = projects.get(chat.projectKey);
        projects.set(chat.projectKey, {
          title: chat.projectLabel,
          isChat: chat.row.isChat,
          count: (known?.count ?? 0) + 1,
        });
      }
      const chosen = chats.projectScope === null ? undefined : projects.get(chats.projectScope);

      const emptyState = (): ListState["emptyState"] => {
        // A list on its way is not an empty one.
        if (!empty || input.loading) return null;
        if (machines.all.length === 0) {
          return {
            action: "connect-node",
            title: t("empty.machine.title"),
            detail: t("empty.machine.detail"),
            actionLabel: t("empty.machine.title"),
          };
        }
        // What an unreached machine has nobody knows, so nothing is said to be missing.
        if (machines.all.every(({ state }) => state === "offline")) {
          const count = machines.all.length;
          return {
            action: "retry",
            title: t("empty.away.title", { count }),
            detail: t("empty.away.detail", { count }),
            actionLabel: t("words.tryAgain"),
          };
        }
        return excludeChatProjects(workspace.projects).length === 0
          ? {
              action: "add-project",
              title: t("empty.projects.title"),
              detail: t("empty.projects.detail"),
              actionLabel: t("addProject"),
            }
          : {
              action: "new-chat",
              title: t("empty.chats.title"),
              detail: t("empty.chats.detail"),
              actionLabel: t("empty.chats.action"),
            };
      };

      return {
        state: {
          loading: input.loading,
          listKey: chatsListKey(chats),
          filter: chats.filter,
          chips: empty
            ? []
            : CHATS_FILTERS.map((filter) => {
                const counted = count(filter);
                const label = t(CHIP_LABEL[filter]);
                return {
                  filter,
                  label,
                  count: counted,
                  accessibilityLabel:
                    counted === null
                      ? label
                      : t("chip.counted", { chip: label, chats: t("chats", { count: counted }) }),
                };
              }),
          machineControl: homeMachineControl(machines.all, chats.nodeScope, t),
          machinePicker: homeMachinePicker(machines.all, t),
          selectedMachineId: chats.nodeScope,
          projectMenu: {
            title: t("projects.title"),
            buttonLabel: chosen
              ? t("projects.filtered", { project: chosen.title })
              : t("projects.filter"),
            choices: [
              { id: null, title: t("projects.all"), count: null, isChat: false },
              ...[...projects].map(([id, project]) => ({ id, ...project })),
            ],
          },
          selectedProjectId: chats.projectScope,
          projectChip: chosen
            ? {
                label: chosen.title,
                accessibilityLabel: t("projects.only", { project: chosen.title }),
              }
            : null,
          line: input.line,
          needsVerification: input.needsVerification,
          actionSets,
          words: wordsOf(t),
          emptyState: emptyState(),
        },
        lists: { rows },
      };
    },
  );

  const needsVerificationOf = derived(
    (input: {
      readonly nodes: ReturnType<typeof settledHubNodes>;
      readonly trustByEnvironmentId: ReturnType<typeof core.hub.trust.read>;
      readonly t: HomeTexts;
    }): ListState["needsVerification"] => {
      const { t } = input;
      const machines = buildNeedsVerificationRows(input);
      if (machines.length === 0) return null;
      return {
        title: t("verify.title"),
        failureTitle: t("words.couldNotConnect"),
        machines: machines.map(({ nodeId, environmentId, label, lockedHistory, ...machine }) => ({
          nodeId,
          environmentId,
          label,
          detail: [
            t(
              machine.trust === "identity-conflict" || machine.trust === "unknown"
                ? TRUST_LABEL[machine.trust]
                : "verify.notVerified",
            ),
            t(machine.online ? "machine.online" : "machine.offline"),
            t(ROLE_LABEL[machine.role]),
          ].join(" · "),
          warning: lockedHistory ? t("verify.locked") : null,
          accessibilityLabel: t("verify.label", { machine: label }),
        })),
      };
    },
  );

  let subscribers = 0;
  let warmed = "";

  /** The waiting ones of the top chats whose machine can say what they ask, and has not yet. */
  const loadingRequestsOf = (
    top: ReadonlyArray<HomeChat>,
    texts: ReadonlyMap<string, string>,
    machines: HomeMachines,
  ): ReadonlySet<string> => {
    const state = useStore.getState();
    return new Set(
      top.flatMap(({ key, row }) =>
        !texts.has(key) &&
        !machines.away.has(row.environmentId) &&
        readEnvironmentMutationReady(row.environmentId) &&
        !selectThreadLiveDetailLoaded(state, row)
          ? [key]
          : [],
      ),
    );
  };

  const read = (): {
    readonly value: ListValue;
    readonly items: ReadonlyArray<HomeItem>;
    readonly top: ReadonlyArray<HomeChat>;
  } => {
    const t = homeTexts.read();
    const listed = home.read();
    const { environments, threads } = listed.workspace;
    const reached = reach.read(environments);
    const { machines, notice } = reached;
    const trust = core.hub.trust.read();
    const configs = getEnvironmentServerConfigsSnapshot();
    const chosen = view.read();
    const scope = scopeOf({ chats: chosen.chats, environments, listed: listed.chats });
    const current = viewOf({ view: chosen, chats: scope });
    const { nodeScope, projectScope } = scope;
    const nowMs = home.now();
    const { onMachine, shown } = sectionsOf({ home: listed, nodeScope, projectScope });
    const items = itemsOf({
      home: listed,
      sections: shown,
      view: current,
      workingFolded: preferences.getPreferencesSnapshot().chatsWorkingFolded === true,
      archivedCount: countArchivedThreads(threads, nodeScope),
      t,
    });
    const top = topOf({ items });
    const waiting = top.filter(isWaiting);
    const texts = requestTexts.read(waiting, t);
    waits.clear();
    for (const { key } of waiting) waits.add(key);
    // Machines at hand are listed; only a phone without one waits for the Hub's.
    const awaitingMachines = environments.length === 0 && isAwaitingHubMachines(trust);
    const line = lineOf({
      machines,
      selected: nodeScope,
      checking: checking.read() > 0,
      phoneOffline: reached.phoneOffline,
      stopped: reached.stopped,
      noticeLabel: notice
        ? connectionText(notice.state, t)
        : awaitingMachines
          ? t("line.loadingMachines")
          : null,
      noticeCanRetry: notice?.canRetry ?? false,
      configs,
      nowMs,
      t,
    });
    const value = build({
      home: listed,
      onMachine,
      shown,
      items,
      top,
      texts,
      loadingRequests: loadingRequestsOf(waiting, texts, machines),
      machines,
      line,
      loading:
        !(catalog.hasHydrated() && preferences.isPreferencesHydrated()) ||
        awaitingMachines ||
        environments.some(
          ({ shellCurrent, connectionState }) => !shellCurrent && connectionState !== "offline",
        ),
      needsVerification: needsVerificationOf({
        nodes: settledHubNodes(trust),
        trustByEnvironmentId: trust,
        t,
      }),
      view: current,
      configs,
      nowMs,
      t,
    });
    return { value, items, top };
  };

  /** Fetches the top chats once the tab has been in front and still for a moment. */
  const warmTopRows = (top: ReadonlyArray<HomeChat>) => {
    if (subscribers === 0 || !focused.read() || !appLifecycle.isForeground()) return;
    const state = useStore.getState();
    const { environments } = home.read().workspace;
    const wanted = JSON.stringify([
      top.map(({ key }) => [key, waits.has(key)]),
      environments.map((environment) => [
        environment.environmentId,
        environment.mutationReady === true,
        selectEnvironmentShellLive(state, environment.environmentId),
      ]),
    ]);
    // The same rows on machines as ready as before must not restart the wait.
    if (wanted === warmed) return;
    warmed = wanted;
    prefetch.show(top.map(({ row }) => scopeThreadRef(row.environmentId, row.threadId)));
  };

  const source: TopicSource<Topics["list"]> = {
    read: () => {
      const { value, top } = read();
      warmTopRows(top);
      return value;
    },
    subscribe: (onChange) => {
      subscribers += 1;
      const tick = () => {
        home.tick();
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
          home.subscribe,
          reach.subscribe,
          homeTexts.subscribe,
          catalog.subscribeHydration,
          (changed) => hostedHubStore.subscribe(changed),
          subscribeHubLaunchState,
          subscribeMobileNativeE2eeEnrollment,
          view.subscribe,
          checking.subscribe,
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

  const waitingOf = derived(
    (input: { readonly home: HomeChats; readonly t: HomeTexts }): TopicValue<Topics["waiting"]> => {
      const count = input.home.chats.filter(isWaiting).length;
      const chats = input.t("chats", { count });
      return {
        state: {
          count,
          accessibilityLabel: count === 0 ? "" : input.t("needsYou", { count, chats }),
        },
        lists: {},
      };
    },
  );

  return {
    /** For a new subscription, whose first read is as of now. */
    source: () => {
      home.tick();
      return source;
    },
    waiting: (): TopicSource<Topics["waiting"]> => ({
      read: () => waitingOf({ home: home.read(), t: homeTexts.read() }),
      subscribe: (onChange) => subscribeAll([home.subscribe, homeTexts.subscribe], onChange),
    }),
    search: ({ query }: Topics["search"]["params"]["Type"]): TopicSource<Topics["search"]> => {
      const write = createRowWriter();
      const find = derived(
        (input: {
          readonly home: HomeChats;
          readonly machines: HomeMachines;
          readonly nowMs: number;
          readonly t: HomeTexts;
        }): TopicValue<Topics["search"]> => {
          const found = searchHomeChats(buildHomeSections(input.home.chats), query);
          const { rows, actionSets } = write(
            found.chats.map((chat, index) => ({
              kind: "chat",
              key: chat.key,
              chat,
              layout: "search",
              nested: false,
              place: { card: false, first: index === 0, last: index === found.chats.length - 1 },
            })),
            {
              t: input.t,
              presets: resolveSnoozeMenuPresets(new Date(input.nowMs)),
              factsOf: rowFacts(input.machines, input.nowMs, query, () => NO_REQUEST),
              readsIcons: () => false,
            },
          );
          return {
            state: {
              heading:
                query.trim() === ""
                  ? input.t("words.searchHint")
                  : input.t("chats", { count: found.count }),
              actionSets,
            },
            lists: { rows },
          };
        },
      );
      return {
        read: () => {
          const listed = home.read();
          const { machines } = reach.read(listed.workspace.environments);
          return find({ home: listed, machines, nowMs: home.now(), t: homeTexts.read() });
        },
        subscribe: (onChange) =>
          subscribeAll([home.subscribe, reach.subscribe, homeTexts.subscribe], onChange),
      };
    },
    /** The row as it is now; undefined once its chat is archived or gone. */
    row: (id: string): InboxThreadRow | undefined => home.read().byKey.get(id)?.row,
    /** The chat at this place of the list as it is shown, from 0; null past its end. */
    rowAt: (position: number): InboxThreadRow | null => {
      const chats = read().items.flatMap((item) => (item.kind === "chat" ? [item.chat] : []));
      return chats[position]?.row ?? null;
    },
    details: (id: string) => {
      const listed = home.read();
      const chat = listed.byKey.get(id);
      if (chat === undefined) return null;
      const nowMs = Date.now();
      const t = homeTexts.read();
      const { machines } = reach.read(listed.workspace.environments);
      const facts = rowFacts(machines, nowMs, "", () => NO_REQUEST)(chat);
      return {
        title: chat.row.title,
        facts: chatFacts(chat, { ...facts, t, layout: "section", nested: false }),
        actions: rowActions(chat.row, resolveSnoozeMenuPresets(new Date(nowMs)), t).menu,
      };
    },
  };
}
