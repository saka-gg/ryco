import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/AppText";
import { SymbolView } from "../../components/AppSymbol";
import { ChipBar } from "../../components/ChipBar";
import { EmptyState } from "../../components/EmptyState";
import { HighlightedText } from "../../components/HighlightedText";
import { useThemeColor } from "../../lib/useThemeColor";
import { goBackOrHome } from "../../navigation/goBackOrHome";
import { CrossRepositorySearch } from "../pullRequests/CrossRepositorySearch";
import { PullRequestFreshnessNotice } from "../pullRequests/PullRequestFreshnessNotice";
import {
  AVAILABLE_SEARCH_SCOPES,
  buildSearchSections,
  SEARCH_COPY,
  SEARCH_REPOSITORY_CHIPS,
  SEARCH_SCOPE_CHIP_LABELS,
  searchEmptyState,
  searchNoResultsCopy,
  searchNotice,
  searchQueryOf,
  searchScopeChips,
  searchShowAllLabel,
  searchSnippetText,
  searchSourcesLive,
  scopesForFilter,
  type SearchResult,
  type SearchGroup,
  type SearchScopeFilter,
} from "@ryco/mobile-core/features/search/model/searchModel";
import { pullRequestSearchGroup } from "@ryco/mobile-core/features/search/model/pullRequestSearchSource";
import { useSearchSources } from "./searchSources";
import { useOpenSearchResult } from "./useOpenSearchResult";

const SEARCH_FIELD_HEIGHT = 40;

/**
 * One search across chats, message text, pull requests and tasks: a field,
 * scope chips, and results grouped by scope with the query's words
 * highlighted. Each scope comes from a search source (`searchSources.ts`).
 *
 * Opening it must feel instant, so its first frame is only the field and the
 * chips: the sources (every machine's threads, tasks, the PRs repository)
 * mount with the first keystroke (`searchSourcesLive`) and stay mounted from
 * then on, each answering progressively.
 */
export function GlobalSearchRouteScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<SearchScopeFilter>("everything");
  const [allRepositories, setAllRepositories] = useState(false);
  const [live, setLive] = useState(false);
  const query = searchQueryOf(text);
  if (searchSourcesLive(live, query) !== live) setLive(true);
  const placeholderColor = useThemeColor("--color-foreground-muted");
  const textColor = useThemeColor("--color-foreground");
  // A cold ryco://search link has nothing beneath: Cancel then opens the tabs.
  const close = () => goBackOrHome(navigation);

  return (
    <View className="flex-1 bg-screen" style={{ paddingTop: insets.top + 6 }}>
      <View className="flex-row items-center gap-3 px-4 pb-3">
        <View
          className="flex-1 flex-row items-center gap-2 rounded-xl bg-subtle-strong px-3"
          style={{ height: SEARCH_FIELD_HEIGHT }}
        >
          <SymbolView
            name="magnifyingglass"
            size={16}
            tintColor={placeholderColor}
            type="monochrome"
          />
          <TextInput
            autoFocus
            accessibilityLabel={SEARCH_COPY.fieldLabel}
            placeholder={SEARCH_COPY.placeholder}
            placeholderTextColor={placeholderColor as string}
            value={text}
            onChangeText={setText}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            clearButtonMode="while-editing"
            className="min-w-0 flex-1 font-sans text-[17px]"
            style={{ height: SEARCH_FIELD_HEIGHT, color: textColor as string }}
          />
        </View>
        <Pressable accessibilityRole="button" hitSlop={8} onPress={close}>
          <Text className="font-ryco-medium text-[17px] text-accent-strong">Cancel</Text>
        </Pressable>
      </View>
      <View className="pb-2">
        <ChipBar
          accessibilityLabel={SEARCH_COPY.scopesLabel}
          items={searchScopeChips(AVAILABLE_SEARCH_SCOPES).map((scope) => ({
            key: scope,
            label: SEARCH_SCOPE_CHIP_LABELS[scope],
            selected: scope === filter,
          }))}
          onSelect={(key) => setFilter(key as SearchScopeFilter)}
        />
      </View>
      {filter === "pullRequests" ? (
        <View className="pb-2">
          <ChipBar
            accessibilityLabel={SEARCH_COPY.repositoriesLabel}
            items={SEARCH_REPOSITORY_CHIPS.map(({ key, label }) => ({
              key,
              label,
              selected: (key === "all") === allRepositories,
            }))}
            onSelect={(key) => setAllRepositories(key === "all")}
          />
        </View>
      ) : null}
      <ScrollView
        className="flex-1"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {filter === "pullRequests" && allRepositories ? (
          query === null ? (
            <SearchPrompt />
          ) : (
            <AllRepositoryResults query={query} onFilter={setFilter} />
          )
        ) : live ? (
          <GlobalSearchResults query={query} filter={filter} onFilter={setFilter} />
        ) : (
          <SearchPrompt />
        )}
      </ScrollView>
    </View>
  );
}

function SearchPrompt() {
  return (
    <View className="px-4 pt-16">
      <EmptyState
        variant="plain"
        title={SEARCH_COPY.prompt.title}
        detail={SEARCH_COPY.prompt.detail}
      />
    </View>
  );
}

/** The sources' groups for the query, mounted once Search has something to search. */
export function GlobalSearchResults(props: {
  readonly query: string | null;
  readonly filter: SearchScopeFilter;
  readonly onFilter: (filter: SearchScopeFilter) => void;
}) {
  const { query, filter } = props;
  const groups = useSearchSources({
    query,
    scopes: scopesForFilter(filter, AVAILABLE_SEARCH_SCOPES),
  });
  const notice = searchNotice({ query, filter, groups });
  return (
    <>
      {notice ? (
        <PullRequestFreshnessNotice
          savedAt={notice.savedAt}
          message={notice.message}
          action={notice.retry ? { label: SEARCH_COPY.retry, run: notice.retry } : undefined}
        />
      ) : null}
      <SearchSections {...props} groups={groups} partial={!!notice} />
    </>
  );
}

function AllRepositoryResults(props: {
  readonly query: string;
  readonly onFilter: (filter: SearchScopeFilter) => void;
}) {
  return (
    <CrossRepositorySearch query={props.query}>
      {(answer) => (
        <SearchSections
          {...props}
          filter="pullRequests"
          groups={[pullRequestSearchGroup(answer)]}
          partial={answer.partial}
        />
      )}
    </CrossRepositorySearch>
  );
}

function SearchSections(props: {
  readonly groups: ReadonlyArray<SearchGroup>;
  readonly query: string | null;
  readonly filter: SearchScopeFilter;
  readonly onFilter: (filter: SearchScopeFilter) => void;
  readonly partial: boolean;
}) {
  const { query, filter, groups } = props;
  const sections = buildSearchSections(groups, filter);
  const empty = searchEmptyState({ query, sections });
  const noResults = searchNoResultsCopy({ query, filter, partial: props.partial });
  return (
    <>
      {sections.map((section) => (
        <View key={section.scope} className="pt-3">
          <View className="flex-row items-center gap-2 px-5 pb-2">
            <Text className="text-xs font-ryco-medium uppercase tracking-wide text-foreground-tertiary">
              {section.title}
            </Text>
            {section.loading ? <ActivityIndicator size="small" /> : null}
          </View>
          {section.results.length > 0 ? (
            <View className="mx-4 overflow-hidden rounded-2xl bg-card">
              {section.results.map((result, index) => (
                <SearchResultRow
                  key={result.key}
                  result={result}
                  query={query ?? ""}
                  first={index === 0}
                />
              ))}
            </View>
          ) : null}
          {section.hiddenCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              className="mx-4 mt-1 min-h-10 justify-center px-1 active:opacity-60"
              onPress={() => props.onFilter(section.scope)}
            >
              <Text className="text-sm font-ryco-medium text-accent-strong">
                {searchShowAllLabel(section)}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ))}
      {empty === "prompt" ? (
        <SearchPrompt />
      ) : empty === "searching" ? (
        <View className="items-center pt-16">
          <ActivityIndicator accessibilityLabel={SEARCH_COPY.searching} />
        </View>
      ) : empty === "no-results" ? (
        <View className="px-4 pt-16">
          <EmptyState variant="plain" title={noResults.title} detail={noResults.detail} />
        </View>
      ) : null}
    </>
  );
}

function SearchResultRow(props: {
  readonly result: SearchResult;
  readonly query: string;
  readonly first: boolean;
}) {
  const { result } = props;
  const open = useOpenSearchResult();
  const iconColor = useThemeColor("--color-icon-muted");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={result.accessibilityLabel}
      onPress={() => open(result)}
      className={`flex-row items-start gap-3 px-3.5 py-3 active:bg-card-alt ${
        props.first ? "" : "border-t border-border-subtle"
      }`}
    >
      <View className="h-5 w-5 items-center justify-center pt-0.5">
        <SymbolView name={result.icon} size={15} tintColor={iconColor} type="monochrome" />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <HighlightedText
          text={result.title}
          query={props.query}
          numberOfLines={1}
          className="font-ryco-medium text-[15px] text-foreground"
          highlightClassName="font-ryco-bold text-[15px] text-foreground"
        />
        {result.snippet ? (
          <HighlightedText
            text={searchSnippetText(result.snippet)}
            query={props.query}
            numberOfLines={2}
            className="text-[13px] leading-[18px] text-foreground-muted"
            highlightClassName="font-ryco-bold text-[13px] leading-[18px] text-foreground"
          />
        ) : null}
        {result.detail ? (
          <Text className="text-xs text-foreground-tertiary" numberOfLines={1}>
            {result.detail}
          </Text>
        ) : null}
      </View>
      {result.trailing ? (
        <Text className="pt-0.5 text-2xs text-foreground-tertiary">{result.trailing}</Text>
      ) : null}
    </Pressable>
  );
}
