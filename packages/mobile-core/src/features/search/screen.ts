import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell, createShared, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createSync } from "../pullRequests/view.ts";
import { openAllRepositoriesSearch } from "./allRepositories.ts";
import type { searchContract } from "./contract.ts";
import {
  AVAILABLE_SEARCH_SCOPES,
  buildSearchSections,
  scopesForFilter,
  searchCopy,
  searchRepositoryChips,
  searchEmptyState,
  searchNoResultsCopy,
  searchNotice,
  searchQueryOf,
  searchScopeChips,
  showAllLabel,
  searchSnippetText,
  type SearchGroup,
  type SearchResult,
  type SearchScopeFilter,
} from "./model/searchModel.ts";
import { openPullRequestSearch } from "./pullRequests.ts";
import { openTaskSearch } from "./tasks.ts";
import { openThreadSearch } from "./threads.ts";
import { searchText, type SearchText } from "./texts.ts";

type ScreenTopic = (typeof searchContract)["topics"]["screen"];
type ScreenValue = TopicValue<ScreenTopic>;
type State = ScreenValue["state"];
type WireResult = State["sections"][number]["results"][number];

interface Asked {
  readonly text: string;
  readonly filter: SearchScopeFilter;
  readonly repositories: "selected" | "all";
}

const NOTHING_ASKED: Asked = { text: "", filter: "everything", repositories: "selected" };

/** What the sources say together. */
interface Answer {
  readonly groups: ReadonlyArray<SearchGroup>;
  readonly notice: State["notice"];
  /** Some repositories may not have been searched. */
  readonly partial: boolean;
}

const NO_ANSWER: Answer = { groups: [], notice: null, partial: false };

const resultId = (result: SearchResult) => `${result.scope}:${result.key}`;

function targetOf({ route }: SearchResult): WireResult["target"] {
  switch (route.name) {
    case "Thread":
      return { kind: "chat", messageId: null, ...route.params };
    case "TaskDetail":
      return { kind: "task", ...route.params };
    case "ProjectPullRequest":
      return { kind: "pull-request", ...route.params };
  }
}

const resultOf = (result: SearchResult, t: SearchText): WireResult => ({
  id: resultId(result),
  symbol: result.icon,
  title: result.title,
  snippet: result.snippet === undefined ? null : searchSnippetText(result.snippet, t),
  detail: result.detail ?? null,
  trailing: result.trailing ?? null,
  accessibilityLabel: result.accessibilityLabel,
  target: targetOf(result),
});

/**
 * The Search screen. Opening it must feel instant, so every machine's threads and tasks and the
 * host of the pull requests are only read once something is searched, and from then on until the
 * screen closes.
 */
export function createSearchScreen(core: PhoneCore) {
  const { appLifecycle } = core.platform;
  const asked = createCell(NOTHING_ASKED);
  const focused = createCell(false);
  let sources: ReturnType<typeof openSources> | null = null;
  let all: ReturnType<typeof openAllRepositoriesSearch> | null = null;

  const openSources = (onChange: () => void) => ({
    threads: openThreadSearch(core, onChange),
    pullRequests: openPullRequestSearch(core, focused.read, onChange),
    tasks: openTaskSearch(core, onChange),
  });
  const each = () => (sources === null ? [] : Object.values(sources));
  const searchesAll = ({ filter, repositories }: Asked) =>
    filter === "pullRequests" && repositories === "all";
  /** The scopes the screen's own sources answer for; none while every repository is searched. */
  const scopesNow = () =>
    searchesAll(asked.read())
      ? new Set<never>()
      : scopesForFilter(asked.read().filter, AVAILABLE_SEARCH_SCOPES);

  const closeAll = () => {
    all?.close();
    all = null;
  };

  const subscribe = createShared((changed) => {
    const sync = createSync(() => {
      const query = searchQueryOf(asked.read().text);
      if (query !== null && !searchesAll(asked.read())) sources ??= openSources(sync);
      const scopes = scopesNow();
      for (const source of each()) source.ask({ query, scopes });
      // Every repository of every machine is read only while the results are looked at.
      if (
        query !== null &&
        searchesAll(asked.read()) &&
        focused.read() &&
        appLifecycle.isForeground()
      )
        all ??= openAllRepositoriesSearch(core, sync);
      else closeAll();
      all?.ask();
    }, changed);
    const stop = subscribeAll([asked.subscribe, focused.subscribe, appLifecycle.subscribe], sync);
    const stopLanguage = i18n.subscribe(changed);
    const stopFocus = focused.subscribe(() => {
      if (focused.read()) sources?.pullRequests.onFocus();
    });
    sync();
    return () => {
      stop();
      stopFocus();
      stopLanguage();
      for (const source of each()) source.close();
      sources = null;
      closeAll();
    };
  });

  const answer = (query: string | null): Answer => {
    if (query === null) return NO_ANSWER;
    const t = searchText();
    if (searchesAll(asked.read())) {
      if (all === null) {
        // The screen comes back in front, or asked this very moment.
        return { ...NO_ANSWER, groups: [{ scope: "pullRequests", results: [], loading: true }] };
      }
      const { group, notice, partial } = all.read(query);
      return {
        groups: [group],
        notice: {
          text: notice.message,
          actionLabel: notice.actionLabel,
        },
        partial,
      };
    }
    const groups = each().flatMap((source) => source.read());
    const notice = searchNotice({ query, filter: asked.read().filter, groups }, t);
    return {
      groups,
      notice:
        notice === undefined
          ? null
          : {
              text:
                notice.savedAt === null
                  ? notice.message
                  : t("pullRequests.savedAt", {
                      when: localeFormatters(i18n.getSnapshot().selection).date(notice.savedAt),
                      message: notice.message,
                    }),
              actionLabel: notice.retry ? t("results.retry") : null,
            },
      partial: notice !== undefined,
    };
  };

  const read = (): ScreenValue => {
    const { text, filter } = asked.read();
    const query = searchQueryOf(text);
    const { groups, notice, partial } = answer(query);
    const t = searchText();
    const copy = searchCopy(t);
    const sections = buildSearchSections(groups, filter, t);
    const emptyOf = (): State["empty"] => {
      switch (searchEmptyState({ query, sections })) {
        case "prompt":
          return { kind: "copy", copy: copy.prompt };
        case "searching":
          return { kind: "searching", label: copy.searching };
        case "no-results":
          return { kind: "copy", copy: searchNoResultsCopy({ query, filter, partial }, t) };
        case null:
          return null;
      }
    };
    return {
      state: {
        placeholder: copy.placeholder,
        fieldLabel: copy.fieldLabel,
        scopesLabel: copy.scopesLabel,
        scopes: searchScopeChips(AVAILABLE_SEARCH_SCOPES).map((filter) => ({
          filter,
          label: t(`scope.${filter}`),
        })),
        repositoriesLabel: copy.repositoriesLabel,
        repositories: searchRepositoryChips(t).map(({ key, label }) => ({
          repositories: key,
          label,
        })),
        query,
        notice,
        sections: sections.map((section) => ({
          scope: section.scope,
          title: section.title,
          loading: section.loading,
          results: section.results.map((result) => resultOf(result, t)),
          showAllLabel: showAllLabel(section, t),
        })),
        empty: emptyOf(),
      },
      lists: {},
    };
  };

  return {
    source: { read, subscribe } satisfies TopicSource<ScreenTopic>,
    ask: asked.write,
    setFocused: focused.write,
    /** What a result's screen does not know: that its chat woke from snooze, and was now seen. */
    opened: (id: string): void => {
      const result = answer(searchQueryOf(asked.read().text))
        .groups.flatMap((group) => group.results)
        .find((candidate) => resultId(candidate) === id);
      if (result?.wokeAt) core.wokeSeen.mark(result.key, result.wokeAt);
    },
    refresh: (): void => {
      if (searchesAll(asked.read())) all?.refresh();
      else {
        for (const group of sources?.pullRequests.read() ?? []) group.notice?.retry?.();
      }
    },
  };
}
