import { i18n } from "@ryco/client-runtime/i18n";
import { mobileTaskSourceMessages } from "@ryco/client-runtime/i18n/messages/mobileTaskSource";
import {
  derivePullRequestsCapabilities,
  PULL_REQUEST_SORT_OPTIONS,
  PULL_REQUEST_STATE_OPTIONS,
  togglePullRequestLabelFilter,
  type StackFootPartTone,
  type StackSpineTone,
} from "@ryco/client-runtime/state/pull-request-review";
import {
  selectBootstrapCompleteForEnvironment,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId } from "@ryco/contracts/base-schemas";

import type { TopicValue } from "../../bridge/implement.ts";
import { createCell, derived, every, subscribeAll } from "../../bridge/source.ts";
import {
  offlineReviewsSnapshot,
  subscribeOfflineReviews,
} from "../../persistence/offlineReviews.ts";
import { createMobileQueryReader } from "../../persistence/mobileQueryReader.ts";
import type { PhoneCore } from "../../runtime.ts";
import {
  buildMachinePickerModel,
  machinePickerEnvironmentsAmong,
} from "../chats/model/machinePickerModel.ts";
import type { machineFactsSource, workspaceSource } from "../chats/sources.ts";
import type { pullRequestsContract } from "./contract.ts";
import { freshnessNoticeText, READ_NOTICE_ACTION } from "./model/pullRequestConfirmations.ts";
import { pullRequestStateGlyph } from "./model/pullRequestGlyphModel.ts";
import {
  countPullRequestTabFilters,
  derivePullRequestListScreen,
  PULL_REQUEST_SEGMENTS,
  pullRequestListReadInputs,
  pullRequestTabListFilters,
  type PullRequestListItemModel,
  type PullRequestsSegment,
  type PullRequestTabFilters,
} from "./model/pullRequestListModel.ts";
import {
  actingPullRequestMachine,
  derivePullRequestRepositoryChoices,
  projectPullRequestChoice,
  pullRequestMachineIds,
  pullRequestRepositoryMachineNote,
  readablePullRequestConnection,
  resolvePullRequestRepositoryChoice,
} from "./model/pullRequestRepositoriesModel.ts";
import {
  patchPullRequestTabFilters,
  pullRequestAllSegmentLabel,
  pullRequestListEmptyState,
  PULL_REQUESTS_PAUSED,
  PULL_REQUESTS_PICKER_TITLE,
  PULL_REQUESTS_SEARCH_PLACEHOLDER,
  pullRequestViewerNotice,
  resetPullRequestTabFilters,
} from "./model/pullRequestTabScreenModel.ts";
import {
  selectPullRequestMachine,
  selectPullRequestRepository,
} from "./model/pullRequestTabStateModel.ts";
import {
  checkCounts,
  diffStats,
  hostReason,
  labelOf,
  mention,
  pullRequestText,
  reviewGlyph,
  stateGlyph,
  timeLabel,
  type Tone,
} from "./presentation.ts";
import { pullRequestListFreshness } from "./pullRequestAnswers.ts";
import type { PullRequestTabStateStore } from "./pullRequestTabState.ts";
import { followSourceControlProvider } from "./sourceControlProvider.ts";
import { createSync, type ScreenView } from "./view.ts";

type ListTopic = (typeof pullRequestsContract)["topics"]["list"];
type ListValue = TopicValue<ListTopic>;
type ListRow = ListValue["lists"]["rows"][number];
type FilterChange =
  (typeof pullRequestsContract)["commands"]["changeFilter"]["payload"]["Type"]["change"];

/** The ages on the rows move on their own. */
const CLOCK_MS = 60_000;

const SPINE = { none: "base", landable: "landable", merged: "merged" } as const satisfies Record<
  StackSpineTone,
  string
>;
const FOOT_TONE: Readonly<Record<StackFootPartTone, Tone>> = {
  merged: "merged",
  landable: "success",
  blocked: "warning",
};

const shortcutText = () => i18n.translator(i18n.getSnapshot(), mobileTaskSourceMessages);

function rowOf(item: PullRequestListItemModel): ListRow {
  switch (item.kind) {
    case "heading":
      return { id: item.key, content: { kind: "heading", title: item.title, count: item.count } };
    case "foot":
      return {
        id: item.key,
        content: {
          kind: "foot",
          base: item.baseRefName,
          parts: item.parts.map(({ text, tone }) => ({ text, tone: FOOT_TONE[tone] })),
        },
      };
    case "row": {
      const { row, spine } = item;
      const t = pullRequestText();
      const said = {
        number: String(row.number),
        title: row.title,
        readiness: row.readinessLabel,
      };
      return {
        id: item.key,
        content: {
          kind: "pull-request",
          number: String(row.number),
          reference: `#${row.number}`,
          author: mention(row.author),
          time: timeLabel(row.updatedAtMs),
          title: row.title,
          glyph: stateGlyph(pullRequestStateGlyph(row)),
          conflict: row.conflict,
          stack: row.stack ? `${row.stack.position}/${row.stack.size}` : null,
          readiness: { label: row.readinessLabel, tone: row.readinessTone },
          labels: row.labels.map(labelOf),
          moreLabels: row.moreLabels > 0 ? `+${row.moreLabels}` : null,
          comments: row.commentsCount > 0 ? String(row.commentsCount) : null,
          checks: row.checkCounts && checkCounts(row.checkCounts),
          review: row.review && reviewGlyph(row.review),
          diff: diffStats(row.additions, row.deletions),
          spine: spine && {
            up: spine.edge === "top" ? null : SPINE[spine.up],
            down: SPINE[spine.down],
          },
          url: row.url,
          branch: row.headRefName,
          startChatLabel: row.state === "open" ? shortcutText()("pull.startChat") : null,
          accessibilityLabel: row.stack
            ? t("row.layer", { ...said, position: row.stack.position, size: row.stack.size })
            : t("row.label", said),
        },
      };
    }
  }
}

function filtersOf(
  filters: PullRequestTabFilters,
  screen: ReturnType<typeof derivePullRequestListScreen>,
  checkRollup: boolean,
): ListValue["state"]["filters"] {
  const state = filters.state ?? "open";
  const sort = filters.sort ?? "readiness";
  const chosen = new Set(filters.label ?? []);
  return {
    active: countPullRequestTabFilters(filters),
    states: PULL_REQUEST_STATE_OPTIONS.map(({ value, label }) => ({
      id: value,
      label,
      selected: value === state,
    })),
    sorts: PULL_REQUEST_SORT_OPTIONS.map(({ value, label }) => ({
      id: value,
      label,
      selected: value === sort,
    })),
    failingOnly: filters.failingOnly === true,
    failingOnlyBlocked: checkRollup ? null : pullRequestText()("filters.failingBlocked"),
    hideDrafts: filters.hideDrafts === true,
    labels: screen.labels.map((label) => ({ ...labelOf(label), selected: chosen.has(label.name) })),
  };
}

function listWords(): ListValue["state"]["words"] {
  const t = pullRequestText();
  const shortcuts = shortcutText();
  return {
    title: t("title"),
    search: t("search"),
    cancel: t("cancel"),
    segments: t("segments"),
    loading: t("loading"),
    searchRepositories: t("repository.search"),
    rowHint: t("rowHint"),
    openOnHost: t("openOnHost"),
    copyLink: shortcuts("pull.copyLink"),
    copyBranch: shortcuts("pull.copyBranch"),
    copied: shortcuts("pull.copied"),
    filters: t("filters"),
    filterState: t("filters.state"),
    filterSort: t("filters.sort"),
    filterShow: t("filters.show"),
    failingOnly: t("filters.failing"),
    hideDrafts: t("filters.drafts"),
    labels: t("labels"),
    reset: t("filters.reset"),
  };
}

/** What the tab and a project's own list change together: one place for both. */
export function pullRequestTabCommands(tabState: PullRequestTabStateStore) {
  const patch = (filters: Parameters<typeof patchPullRequestTabFilters>[1]) =>
    tabState.update((state) => patchPullRequestTabFilters(state, filters));
  return {
    selectMachine: (environmentId: string | null) =>
      tabState.update((state) => selectPullRequestMachine(state, environmentId)),
    selectRepository: (key: string) =>
      tabState.update((state) => selectPullRequestRepository(state, key)),
    selectSegment: (segment: PullRequestsSegment) =>
      tabState.update((state) =>
        state.filters.segment === segment ? state : patchPullRequestTabFilters(state, { segment }),
      ),
    changeFilter: (change: FilterChange) => {
      switch (change.kind) {
        case "state": {
          const option = PULL_REQUEST_STATE_OPTIONS.find(({ value }) => value === change.id);
          if (option) patch({ state: option.value === "open" ? undefined : option.value });
          return;
        }
        case "sort": {
          const option = PULL_REQUEST_SORT_OPTIONS.find(({ value }) => value === change.id);
          if (option) patch({ sort: option.value === "readiness" ? undefined : option.value });
          return;
        }
        case "failing-only":
          patch({ failingOnly: change.on ? true : undefined });
          return;
        case "hide-drafts":
          patch({ hideDrafts: change.on ? true : undefined });
          return;
        case "label":
          tabState.update((state) =>
            patchPullRequestTabFilters(state, {
              label: togglePullRequestLabelFilter(state.filters.label, change.name),
            }),
          );
          return;
        case "reset":
          tabState.update(resetPullRequestTabFilters);
      }
    },
  };
}

export interface PullRequestListView extends ScreenView {
  readonly read: () => ListValue;
  readonly search: (query: string | null) => void;
}

/** One screen's list: the tab's own, or a project's. */
export function openPullRequestList(
  core: Pick<PhoneCore, "platform" | "pullRequests">,
  sources: {
    readonly workspace: ReturnType<typeof workspaceSource>;
    readonly facts: ReturnType<typeof machineFactsSource>;
  },
  fixed: { readonly environmentId: string; readonly projectId: string } | null,
): PullRequestListView {
  const { reads, sourceControl, tabState, supervisor, apis } = core.pullRequests;
  const { appLifecycle } = core.platform;
  const { workspace, facts } = sources;
  const listeners = new Set<() => void>();
  const query = createCell<string | null>(null);
  let onScreen = true;
  let nowMs = Date.now();

  const sync = createSync(
    () => {
      const { environmentId, cwd } = target();
      provider.show(environmentId, cwd);
      const inputs = inputsOf();
      state.show(inputs.state, environmentId);
      authored.show(inputs.authored, environmentId);
      requested.show(inputs.reviewRequested, environmentId);
    },
    () => {
      for (const listener of [...listeners]) listener();
    },
  );
  const deps = { supervisor, isFocused: () => onScreen, onChange: () => sync() };
  const provider = followSourceControlProvider({
    ...deps,
    apis,
    mirror: sourceControl.sourceControlProviderMirror,
  });
  const state = createMobileQueryReader(reads.pullRequestListQuery, deps);
  const authored = createMobileQueryReader(reads.pullRequestListQuery, deps);
  const requested = createMobileQueryReader(reads.pullRequestListQuery, deps);

  const machineIdsOf = derived(
    ({ projects }: { readonly projects: ReturnType<typeof workspace.read>["projects"] }) =>
      pullRequestMachineIds(projects),
  );
  const choicesOf = derived(
    (input: {
      readonly projects: ReturnType<typeof workspace.read>["projects"];
      readonly environmentId: string | null;
      readonly connected: ReadonlySet<EnvironmentId>;
      readonly acting: ReadonlySet<EnvironmentId>;
      readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
    }) =>
      derivePullRequestRepositoryChoices({
        ...input,
        projects:
          input.environmentId === null
            ? input.projects
            : input.projects.filter((project) => project.environmentId === input.environmentId),
      }),
  );

  /** Whose repository is shown, and what else there is to pick. */
  function selection() {
    const { environments, projects } = workspace.read();
    if (fixed !== null) {
      const project = projects.find(
        (entry) =>
          entry.environmentId === fixed.environmentId && entry.id === (fixed.projectId as string),
      );
      const choice =
        project === undefined
          ? null
          : projectPullRequestChoice(
              project,
              environments.find((entry) => entry.environmentId === project.environmentId),
            );
      return { environments, choice, choices: [], machineIds: null, machineId: null };
    }
    const machineIds = machineIdsOf({ projects });
    const saved = tabState.read().environmentId;
    const machineId =
      saved !== null && machineIds.has(EnvironmentId.make(saved))
        ? EnvironmentId.make(saved)
        : null;
    const ids = (wanted: (entry: (typeof environments)[number]) => boolean) =>
      new Set(environments.filter(wanted).map((entry) => entry.environmentId));
    const choices = choicesOf({
      projects,
      environmentId: machineId,
      connected: ids((entry) => readablePullRequestConnection(entry.connectionState)),
      acting: ids(actingPullRequestMachine),
      environmentLabels: new Map(environments.map((entry) => [entry.environmentId, entry.label])),
    });
    const choice = tabState.isLoaded()
      ? resolvePullRequestRepositoryChoice(choices, tabState.read().repositoryKey)
      : null;
    return { environments, choice, choices, machineIds, machineId };
  }

  /**
   * No machine has said yet which repositories it has: nothing is known of them,
   * which is not the same as there being none.
   */
  function awaitedMachines() {
    const { environments, projects } = workspace.read();
    const known = useStore.getState();
    if (
      projects.length > 0 ||
      environments.length === 0 ||
      environments.some(({ environmentId }) =>
        selectBootstrapCompleteForEnvironment(known, environmentId),
      )
    ) {
      return null;
    }
    const t = pullRequestText();
    const expected = environments.some(
      ({ connectionState }) =>
        connectionState === "reconnecting" || readablePullRequestConnection(connectionState),
    );
    return {
      kind: expected ? "loading-rows" : "plain",
      title: expected ? t("loading") : t("empty.unreachable"),
      detail: expected ? "" : t("empty.unreachableDetail"),
      offersReset: false,
    } as const;
  }

  function target() {
    const { choice } = selection();
    return { environmentId: choice?.environmentId ?? null, cwd: choice?.cwd ?? null };
  }

  const filtersNow = derived(
    (input: {
      readonly filters: ReturnType<typeof tabState.read>["filters"];
      readonly query: string | null;
    }): PullRequestTabFilters =>
      input.query !== null && input.query.trim().length > 0
        ? { ...input.filters, q: input.query }
        : input.filters,
  );
  const filters = () => filtersNow({ filters: tabState.read().filters, query: query.read() });

  function inputsOf() {
    const { environmentId, cwd } = target();
    const inputs = pullRequestListReadInputs({
      checkoutKnown: environmentId !== null && cwd !== null,
      provider: provider.read(),
      filters: pullRequestTabListFilters(filters()),
    });
    return {
      state: { environmentId, cwd, ...inputs.state },
      authored: { environmentId, cwd, ...inputs.authored },
      reviewRequested: { environmentId, cwd, ...inputs.reviewRequested },
    };
  }

  const readOf = () =>
    derived(
      (input: {
        readonly data: ReturnType<typeof state.read>["data"];
        readonly error: Error | null;
        readonly isLoading: boolean;
      }) => input,
    );
  const [stateRead, authoredRead, requestedRead] = [readOf(), readOf(), readOf()];
  const screenOf = derived(
    (input: {
      readonly state: ReturnType<typeof stateRead>;
      readonly authored: ReturnType<typeof stateRead>;
      readonly reviewRequested: ReturnType<typeof stateRead>;
      readonly provider: ReturnType<typeof provider.read>;
      readonly filters: PullRequestTabFilters;
    }) =>
      derivePullRequestListScreen({
        reads: {
          state: input.state,
          authored: input.authored,
          reviewRequested: input.reviewRequested,
        },
        provider: input.provider,
        filters: pullRequestTabListFilters(input.filters),
        narrow: {
          failingOnly: input.filters.failingOnly === true,
          hideDrafts: input.filters.hideDrafts === true,
        },
      }),
  );
  const rowsOf = derived(
    ({
      items,
    }: {
      readonly items: ReadonlyArray<PullRequestListItemModel>;
      readonly nowMs: number;
      readonly language: ReturnType<typeof i18n.getSnapshot>;
    }) => items.map(rowOf),
  );

  /**
   * Without its machine, a pull request whose changes were kept can have left the saved list, and
   * after a start nothing is known of the repositories.
   */
  function offlineOf(
    choice: ReturnType<typeof selection>["choice"],
    items: ReadonlyArray<PullRequestListItemModel>,
    isUnreachable: boolean,
  ): ListValue["state"]["offline"] {
    if (choice === null ? !isUnreachable : choice.connected) return null;
    const listed = new Set(items.flatMap((item) => (item.kind === "row" ? [item.row.number] : [])));
    const kept = offlineReviewsSnapshot().entries.filter((entry) =>
      choice === null
        ? fixed === null ||
          (entry.environmentId === fixed.environmentId && entry.projectId === fixed.projectId)
        : entry.environmentId === choice.environmentId &&
          entry.projectId === choice.projectId &&
          entry.cwd === choice.cwd &&
          !listed.has(entry.number),
    );
    return kept.length === 0
      ? null
      : {
          title: pullRequestText()("offline.list"),
          items: kept.map(({ key, environmentId, projectId, cwd, number }) => ({
            id: key,
            environmentId,
            projectId,
            number: String(number),
            reference: choice === null ? `${cwd.split(/[\\/]/u).at(-1)} #${number}` : `#${number}`,
          })),
        };
  }

  function read(): ListValue {
    const { environments, choice, choices, machineIds, machineId } = selection();
    const answers = [state.read(), authored.read(), requested.read()] as const;
    const offline = choice !== null && !choice.connected;
    const part = (answer: (typeof answers)[number]) => ({
      data: answer.data,
      // A machine that is away refuses nothing: what is kept of it is shown as it was.
      error: offline && answer.data !== null ? null : answer.error,
      isLoading: answer.isLoading,
    });
    const chosen = filters();
    const host = provider.read();
    const screen = screenOf({
      state: stateRead(part(answers[0])),
      authored: authoredRead(part(answers[1])),
      reviewRequested: requestedRead(part(answers[2])),
      provider: host,
      filters: chosen,
    });
    const freshness = pullRequestListFreshness(answers, screen.error);
    const machine = environments.find(
      (environment) => environment.environmentId === choice?.environmentId,
    );
    const shown = filtersOf(chosen, screen, derivePullRequestsCapabilities(host).listCheckRollup);
    const searched = query.read();
    // The reads for "Mine" and "To review" may have answered where the whole list did not.
    const hasRows = screen.items.length > 0;
    const awaited = choice === null && awaitedMachines();
    const empty =
      (fixed === null && awaited) ||
      pullRequestListEmptyState({
        hasRepository: choice !== null,
        decided: tabState.isLoaded() || fixed !== null,
        offline,
        machine: machine?.label ?? null,
        searching: searched !== null && searched.trim().length > 0,
        segment: chosen.segment,
        activeFilters: shown.active,
        screen,
      });
    const factsOf = facts.read();
    const picker =
      machineIds === null
        ? null
        : buildMachinePickerModel({
            environments: machinePickerEnvironmentsAmong(environments, machineIds),
            selected: machineId,
            factsOf,
            now: nowMs,
          });
    const machinesWithRepositories = new Set(choices.map((entry) => entry.environmentId)).size;
    const t = pullRequestText();
    const notice = offline
      ? t("machine.offline", { machine: machine?.label ?? t("machine.unnamed") })
      : (freshness.refreshNotice ?? (hasRows && screen.status === "error" ? screen.error : null));
    return {
      state: {
        words: listWords(),
        machines: (picker?.rows ?? []).map((row) => ({
          id: row.environmentId,
          label: row.label,
          kind: factsOf(row.environmentId, row.label).kind,
          tone: row.tone,
          status: row.status,
          detail: row.detail,
        })),
        selectedMachineId: machineId,
        machinesStatus: picker?.allStatus ?? "",
        machinesDetail: picker?.allDetail ?? "",
        pickerTitle: PULL_REQUESTS_PICKER_TITLE,
        repositories: choices.map((entry) => ({
          id: entry.key,
          title: entry.label,
          note: pullRequestRepositoryMachineNote(entry, machinesWithRepositories),
        })),
        repositoryId: choice?.key ?? null,
        repositoryLabel: choice?.label ?? t("repository"),
        repositoryAccessibilityLabel: choice
          ? t("repository.choose", { name: choice.label })
          : t("repository.none"),
        segments: screen.involvementSupported
          ? PULL_REQUEST_SEGMENTS.map(({ value, label }) => ({
              segment: value,
              label: value === "all" ? pullRequestAllSegmentLabel(chosen.state) : label,
              count: value === "review" ? screen.segmentCounts.review || null : null,
            }))
          : [],
        segment: screen.involvementSupported ? chosen.segment : "all",
        searchPlaceholder: PULL_REQUESTS_SEARCH_PLACEHOLDER,
        filters: shown,
        notice:
          notice === null
            ? null
            : {
                text: freshnessNoticeText(freshness.savedAt, hostReason(notice)),
                action:
                  offline || freshness.refreshing
                    ? null
                    : { kind: "retry", label: READ_NOTICE_ACTION.retry },
              },
        viewerNotice:
          choice?.connected && !choice.canAct && machine?.role === "viewer"
            ? pullRequestViewerNotice(machine.label)
            : null,
        error: screen.status !== "error" && notice === null ? hostReason(screen.error) : null,
        paused: screen.paused ? PULL_REQUESTS_PAUSED : null,
        empty: hasRows
          ? null
          : empty && {
              kind: empty.kind,
              title: empty.title,
              detail: hostReason(empty.detail),
              resetLabel: empty.offersReset ? t("filters.resetAll") : null,
              retryLabel: screen.status === "error" && !offline ? t("empty.retry") : null,
            },
        offline: offlineOf(choice, screen.items, awaited !== false && awaited?.kind === "plain"),
        project: choice && {
          environmentId: choice.environmentId,
          projectId: choice.projectId,
        },
      },
      lists: { rows: rowsOf({ items: screen.items, nowMs, language: i18n.getSnapshot() }) },
    };
  }

  const tick = () => {
    nowMs = Date.now();
    sync();
  };
  let stopClock: (() => void) | null = null;
  const followClock = () => {
    const runs = onScreen && appLifecycle.isForeground();
    if (runs === (stopClock !== null)) return;
    stopClock?.();
    stopClock = runs ? every(CLOCK_MS)(tick) : null;
    if (runs) tick();
  };
  const stop = subscribeAll(
    [
      subscribeOfflineReviews,
      workspace.subscribe,
      facts.subscribe,
      tabState.subscribe,
      query.subscribe,
      i18n.subscribe,
    ],
    () => sync(),
  );
  const stopLifecycle = appLifecycle.subscribe(followClock);
  sync();
  followClock();

  return {
    read,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    search: (text) => query.write(text),
    setOnScreen: (next) => {
      if (next === onScreen) return;
      onScreen = next;
      followClock();
      if (!next) return;
      for (const reader of [state, authored, requested, provider]) reader.onFocus();
    },
    refresh: async () => {
      const inputs = inputsOf();
      const asked = [inputs.state, inputs.authored, inputs.reviewRequested].filter(
        (input) => input.enabled,
      );
      for (const input of asked) reads.requestFreshPullRequestList(input);
      await Promise.all(
        asked.map((input) =>
          reads.pullRequestListQuery.refreshAsync(reads.pullRequestListQuery.keyOf(input)),
        ),
      );
    },
    close: () => {
      stop();
      stopLifecycle();
      stopClock?.();
      for (const reader of [state, authored, requested, provider]) reader.stop();
    },
  };
}
