import { MenuView, type NativeActionEvent } from "@react-native-menu/menu";
import { useNavigation } from "@react-navigation/native";
import { derivePullRequestsCapabilities } from "@ryco/client-runtime/state/pull-request-review";
import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import * as Haptics from "expo-haptics";
import { useMemo, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useShallow } from "zustand/react/shallow";

import { SymbolView } from "../../components/AppSymbol";
import { HeaderIconButton } from "../../components/HeaderIconButton";
import { MachinePickerButton } from "../../components/MachinePickerButton";
import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBanner } from "../../components/ErrorBanner";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { cn } from "../../lib/cn";
import { openWebLink } from "../../lib/openWebLink";
import { useThemeColor } from "../../lib/useThemeColor";
import { selectProjectsAcrossEnvironments, useStore } from "../../state/threadsRuntime";
import { machinePickerEnvironmentsAmong } from "@ryco/mobile-core/features/chats/model/machinePickerModel";
import { useHomeEnvironments } from "../home/useHomeEnvironments";
import { PullRequestFreshnessNotice } from "./PullRequestFreshnessNotice";
import { PullRequestFilterSheet } from "./PullRequestFilterSheet";
import { OfflinePatchLinks } from "./OfflinePatchActions";
import {
  countPullRequestTabFilters,
  PULL_REQUEST_SEGMENTS,
  pullRequestTabListFilters,
  type PullRequestListItemModel,
  type PullRequestListRow,
  type PullRequestsSegment,
  type PullRequestTabFilters,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestListModel";
import {
  projectPullRequestChoice,
  pullRequestRepositoryMachineNote,
  type PullRequestRepositoryChoice,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestRepositoriesModel";
import {
  patchPullRequestTabFilters,
  pullRequestAllSegmentLabel,
  pullRequestListEmptyState,
  PULL_REQUESTS_PAUSED,
  PULL_REQUESTS_PICKER_TITLE,
  PULL_REQUESTS_SEARCH_PLACEHOLDER,
  pullRequestViewerNotice,
  resetPullRequestTabFilters,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestTabScreenModel";
import {
  PullRequestStackFoot,
  PullRequestTabRow,
  type PullRequestRowAction,
} from "./PullRequestTabRow";
import {
  selectPullRequestMachine,
  selectPullRequestRepository,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestTabStateModel";
import { usePullRequestList, useSourceControlProvider } from "./usePullRequestData";
import { usePullRequestTabChoice } from "./usePullRequestRepositoryChoices";
import { updatePullRequestTabState, usePullRequestTabState } from "./usePullRequestTabState";

function RepositoryPicker(props: {
  readonly choices: ReadonlyArray<PullRequestRepositoryChoice>;
  readonly selected: PullRequestRepositoryChoice | null;
  readonly onSelect: (key: string) => void;
}) {
  const icon = useThemeColor("--color-icon-muted") as string;
  const machines = new Set(props.choices.map((choice) => choice.environmentId)).size;
  const actions = props.choices.map((choice) => {
    const note = pullRequestRepositoryMachineNote(choice, machines);
    return {
      id: choice.key,
      title: choice.label,
      ...(note !== null ? { subtitle: note } : {}),
      state: choice.key === props.selected?.key ? ("on" as const) : ("off" as const),
    };
  });
  const onPressAction = (event: NativeActionEvent) => props.onSelect(event.nativeEvent.event);
  return (
    <MenuView title="Repository" actions={actions} onPressAction={onPressAction}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Repository ${props.selected?.label ?? "none"}. Change repository.`}
        className="h-10 max-w-60 flex-row items-center gap-1.5 rounded-full bg-subtle px-3.5 active:bg-subtle-strong"
      >
        <Text className="shrink text-sm font-ryco-bold text-foreground" numberOfLines={1}>
          {props.selected?.label ?? "Repository"}
        </Text>
        <SymbolView name="chevron.down" size={11} tintColor={icon} />
      </Pressable>
    </MenuView>
  );
}

function Segments(props: {
  readonly selected: PullRequestsSegment;
  readonly counts: Readonly<Record<PullRequestsSegment, number | null>>;
  readonly allLabel: string;
  readonly involvement: boolean;
  readonly onSelect: (segment: PullRequestsSegment) => void;
}) {
  const segments = props.involvement
    ? PULL_REQUEST_SEGMENTS
    : PULL_REQUEST_SEGMENTS.filter((segment) => segment.value === "all");
  if (segments.length < 2) return null;
  return (
    <View accessibilityRole="tablist" className="mx-4 flex-row rounded-xl bg-subtle p-0.5">
      {segments.map((segment) => {
        const selected = segment.value === props.selected;
        const count = segment.value === "review" ? props.counts.review : null;
        return (
          <Pressable
            key={segment.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => props.onSelect(segment.value)}
            className={cn(
              "h-9 flex-1 flex-row items-center justify-center gap-1.5 rounded-[10px]",
              selected ? "bg-card" : "active:opacity-70",
            )}
          >
            <Text
              className={cn(
                "text-sm",
                selected ? "font-ryco-bold text-foreground" : "text-foreground-muted",
              )}
            >
              {segment.value === "all" ? props.allLabel : segment.label}
            </Text>
            {count !== null && count > 0 ? (
              <View className="h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1">
                <Text className="text-[11px] font-ryco-bold text-primary-foreground">{count}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function SearchField(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onCancel: () => void;
}) {
  const ref = useRef<TextInput>(null);
  const icon = useThemeColor("--color-icon-muted") as string;
  const placeholder = useThemeColor("--color-placeholder") as string;
  const text = useThemeColor("--color-foreground") as string;
  return (
    <View className="flex-row items-center gap-3 px-4">
      <View className="h-10 flex-1 flex-row items-center gap-2 rounded-xl bg-subtle px-3">
        <SymbolView name="magnifyingglass" size={14} tintColor={icon} />
        <TextInput
          ref={ref}
          autoFocus
          value={props.value}
          onChangeText={props.onChange}
          placeholder={PULL_REQUESTS_SEARCH_PLACEHOLDER}
          placeholderTextColor={placeholder}
          returnKeyType="search"
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
          className="h-10 flex-1 font-sans text-base"
          style={{ color: text }}
        />
      </View>
      <Pressable accessibilityRole="button" onPress={props.onCancel} className="active:opacity-60">
        <Text className="text-base text-primary">Cancel</Text>
      </Pressable>
    </View>
  );
}

/** Placeholder rows while the first list read is on its way. */
function LoadingRows() {
  return (
    <View accessible accessibilityLabel="Loading pull requests" className="pt-1">
      {[0, 1, 2, 3, 4].map((index) => (
        <View key={index} className="flex-row gap-3 px-4" style={{ opacity: 1 - index * 0.16 }}>
          <View className="mt-3.5 h-5 w-5 rounded-full bg-subtle" />
          <View className="flex-1 gap-2 border-b border-border-subtle py-3">
            <View className="h-3 w-24 rounded bg-subtle" />
            <View className="h-4 w-11/12 rounded bg-subtle" />
            <View className="h-3 w-1/2 rounded bg-subtle" />
          </View>
        </View>
      ))}
    </View>
  );
}

export interface PullRequestsListScreenProps {
  /**
   * `tab`: the PRs tab's root (no navigation header; picks among every
   * repository). `route`: one project's list pushed under a header.
   */
  readonly variant: "tab" | "route";
  readonly fixedProject?: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  };
}

/**
 * The phone's pull requests for one repository at a time: Mine, To review
 * and All, ranked like the web's list (most urgent first, stacks as units),
 * with the host's checks, review verdict and diff size on every row.
 */
export function PullRequestsListScreen(props: PullRequestsListScreenProps) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const tabChoice = usePullRequestTabChoice();
  const { choices } = tabChoice;
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const environments = useHomeEnvironments();
  const pickerEnvironments = useMemo(
    () => machinePickerEnvironmentsAmong(environments, tabChoice.machineIds),
    [environments, tabChoice.machineIds],
  );
  const tabState = usePullRequestTabState();
  const tabStateLoaded = tabChoice.loaded;
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const mutedIcon = useThemeColor("--color-icon-muted") as string;

  const fixed = props.fixedProject;
  const fixedProject =
    fixed === undefined
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === fixed.environmentId && project.id === fixed.projectId,
        ) ?? null);
  const choice: PullRequestRepositoryChoice | null =
    fixed === undefined
      ? tabChoice.choice
      : fixedProject === null
        ? null
        : projectPullRequestChoice(
            fixedProject,
            environments.find(
              (environment) => environment.environmentId === fixedProject.environmentId,
            ),
          );
  const environmentId = choice?.environmentId ?? null;
  const cwd = choice?.cwd ?? null;
  const machine = environments.find((environment) => environment.environmentId === environmentId);
  const provider = useSourceControlProvider(environmentId, cwd);
  const filters: PullRequestTabFilters = {
    ...tabState.filters,
    ...(searching && query.trim().length > 0 ? { q: query } : {}),
  };
  const list = usePullRequestList({
    environmentId,
    cwd,
    provider,
    filters: pullRequestTabListFilters(filters),
    failingOnly: filters.failingOnly,
    hideDrafts: filters.hideDrafts,
  });
  const { screen } = list;
  const capabilities = derivePullRequestsCapabilities(provider);
  const activeFilters = countPullRequestTabFilters(filters);
  const allLabel = pullRequestAllSegmentLabel(filters.state);

  const selectSegment = (segment: PullRequestsSegment) => {
    if (segment === filters.segment) return;
    void Haptics.selectionAsync();
    updatePullRequestTabState((state) => ({
      ...state,
      filters: { ...state.filters, segment },
    }));
  };
  const selectRepository = (key: string) => {
    void Haptics.selectionAsync();
    updatePullRequestTabState((state) => selectPullRequestRepository(state, key));
  };
  const selectMachine = (environmentId: EnvironmentId | null) =>
    updatePullRequestTabState((state) => selectPullRequestMachine(state, environmentId));
  const patchFilters = (patch: Partial<PullRequestTabFilters>) =>
    updatePullRequestTabState((state) => patchPullRequestTabFilters(state, patch));
  const resetFilters = () => updatePullRequestTabState(resetPullRequestTabFilters);
  const openPullRequest = (row: PullRequestListRow) => {
    if (choice === null) return;
    navigation.navigate("ProjectPullRequest", {
      environmentId: choice.environmentId,
      projectId: choice.projectId,
      number: String(row.number),
    });
  };
  const onRowAction = (row: PullRequestListRow, action: PullRequestRowAction) => {
    switch (action) {
      case "open-host":
        openWebLink(row.url);
        return;
      case "copy-link":
        copyTextWithHaptic(row.url, { target: "pull request link" });
        return;
      case "copy-branch":
        copyTextWithHaptic(row.headRefName, { target: "branch name" });
        return;
    }
  };

  const offline = choice !== null && !choice.connected;
  const readOnly = choice !== null && choice.connected && !choice.canAct;
  const header = (
    <View
      className="gap-3 pb-2"
      style={props.variant === "tab" ? { paddingTop: insets.top + 6 } : { paddingTop: 8 }}
    >
      {searching ? (
        <SearchField
          value={query}
          onChange={setQuery}
          onCancel={() => {
            setSearching(false);
            setQuery("");
          }}
        />
      ) : (
        <View className="flex-row items-center gap-2 px-4">
          {props.variant === "tab" && pickerEnvironments.length > 0 ? (
            <MachinePickerButton
              environments={pickerEnvironments}
              selected={tabChoice.environmentId}
              title={PULL_REQUESTS_PICKER_TITLE}
              onSelect={selectMachine}
              onManage={() => navigation.navigate("Connections")}
            />
          ) : null}
          <View className="flex-1" />
          <HeaderIconButton
            icon="magnifyingglass"
            accessibilityLabel="Search pull requests"
            filled
            onPress={() => setSearching(true)}
          />
          <HeaderIconButton
            icon="line.3.horizontal.decrease"
            accessibilityLabel="Filters"
            badge={activeFilters}
            filled
            onPress={() => setFiltersOpen(true)}
          />
        </View>
      )}
      {props.variant === "tab" && !searching ? (
        <View className="gap-2">
          <Text className="px-4 text-[32px] leading-[38px] font-ryco-bold text-foreground">
            Pull requests
          </Text>
          {choices.length > 0 ? (
            <View className="flex-row px-4">
              <RepositoryPicker choices={choices} selected={choice} onSelect={selectRepository} />
            </View>
          ) : null}
        </View>
      ) : null}
      <Segments
        selected={screen.involvementSupported ? filters.segment : "all"}
        counts={screen.segmentCounts}
        allLabel={allLabel}
        involvement={screen.involvementSupported}
        onSelect={selectSegment}
      />
      {offline || list.refreshNotice !== null ? (
        <PullRequestFreshnessNotice
          savedAt={list.savedAt}
          message={
            offline ? `${machine?.label ?? "This machine"} is offline.` : list.refreshNotice!
          }
          action={!offline && !list.refreshing ? { label: "Retry", run: list.refresh } : undefined}
        />
      ) : null}
      {choice && machine && !searching ? (
        <OfflinePatchLinks
          choice={choice}
          role={machine.role}
          onOpen={(number) =>
            navigation.navigate("ProjectPullRequest", {
              environmentId: choice.environmentId,
              projectId: choice.projectId,
              number: String(number),
              tab: "files",
            })
          }
        />
      ) : null}
      {readOnly && machine?.role === "viewer" ? (
        <View className="mx-4 flex-row items-center gap-2 rounded-xl bg-subtle px-3 py-2.5">
          <SymbolView name="eye" size={14} tintColor={mutedIcon} />
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
            {pullRequestViewerNotice(machine.label)}
          </Text>
        </View>
      ) : null}
      {screen.error !== null && screen.status !== "error" && !offline && !list.refreshNotice ? (
        <View className="px-4">
          <ErrorBanner message={screen.error} />
        </View>
      ) : null}
      {screen.paused ? (
        <Text className="px-5 text-xs text-foreground-muted">{PULL_REQUESTS_PAUSED}</Text>
      ) : null}
    </View>
  );

  const empty = pullRequestListEmptyState({
    hasRepository: choice !== null,
    decided: tabStateLoaded || fixed !== undefined,
    offline,
    machine: machine?.label ?? null,
    searching: searching && query.trim().length > 0,
    segment: filters.segment,
    activeFilters,
    screen,
  });

  return (
    <View className="flex-1 bg-screen">
      <FlatList<PullRequestListItemModel>
        className="flex-1"
        contentInsetAdjustmentBehavior={props.variant === "route" ? "automatic" : "never"}
        data={screen.items}
        keyExtractor={(item) => item.key}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        renderItem={({ item }) => {
          switch (item.kind) {
            case "heading":
              return (
                <View className="flex-row items-baseline gap-2 px-4 pb-1 pt-4">
                  <Text className="text-sm font-ryco-bold text-foreground">{item.title}</Text>
                  <Text className="text-xs text-foreground-tertiary">{item.count}</Text>
                </View>
              );
            case "row":
              return (
                <PullRequestTabRow
                  row={item.row}
                  spine={item.spine}
                  onPress={openPullRequest}
                  onAction={onRowAction}
                />
              );
            case "foot":
              return <PullRequestStackFoot baseRefName={item.baseRefName} parts={item.parts} />;
          }
        }}
        ListEmptyComponent={
          empty === null ? null : empty.kind === "loading-rows" ? (
            <LoadingRows />
          ) : (
            <View className="px-6 py-14">
              <EmptyState
                variant={empty.kind}
                title={empty.title}
                detail={empty.detail}
                {...(empty.offersReset
                  ? { actionLabel: "Reset filters", onAction: resetFilters }
                  : {})}
              />
            </View>
          )
        }
        refreshControl={
          <RefreshControl
            refreshing={list.refreshing}
            onRefresh={list.refresh}
            progressViewOffset={props.variant === "tab" ? insets.top : undefined}
          />
        }
        contentContainerStyle={{ paddingBottom: insets.bottom + 96 }}
      />
      <PullRequestFilterSheet
        visible={filtersOpen}
        filters={filters}
        labels={screen.labels}
        checkRollup={capabilities.listCheckRollup}
        onChange={patchFilters}
        onReset={resetFilters}
        onClose={() => setFiltersOpen(false)}
      />
    </View>
  );
}

/** The PRs tab's root screen. Mount it without a navigation header. */
export function PullRequestsTabScreen() {
  return <PullRequestsListScreen variant="tab" />;
}
