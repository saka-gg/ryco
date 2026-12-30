import { selectCompletionReturnsByChildThreadId } from "@ryco/client-runtime/state/agentControl";
import {
  deriveThreadAgentPanelModel,
  deriveThreadSubagents,
  emptyAgentPanelModel,
  hasThreadAgentActivity,
  isThreadAgentSessionLive,
} from "@ryco/client-runtime/state/session";
import {
  subagentStopKey,
  type SubagentStopIdentity,
} from "@ryco/client-runtime/state/session/subagentStop";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import type { AgentControlProposalView } from "@ryco/contracts/agent-control";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { useShallow } from "zustand/react/shallow";

import { AppText as Text } from "../../components/AppText";
import { SymbolView } from "../../components/AppSymbol";
import { ensureEnvironmentApi } from "../../connection/environmentApi";
import { cn } from "../../lib/cn";
import { useSecondClock } from "../../lib/useSecondClock";
import { useThemeColor } from "../../lib/useThemeColor";
import {
  isArchivedThreadStub,
  selectDelegatedChildThreadsForThreadRef,
  useStore,
  type SidebarThreadSummary,
  type Thread,
} from "../../state/threadsRuntime";
import { useThreadsVisibleWhileSharing } from "../../state/sharingMode";
import type { InboxEnvironment } from "@ryco/mobile-core/features/chats/model/inboxModel";
import { stopThreadSubagent } from "./sessionActions";
import { AgentMessageBox } from "./AgentMessageBox";
import {
  subagentMessageRequest,
  type SubagentMessageIdentity,
} from "@ryco/client-runtime/state/session/subagentMessage";
import { startSubagentStop, subagentStopRequests } from "./subagentStopRequests";
import {
  buildThreadAgentsEntry,
  buildThreadAgentsSheetModel,
  threadAgentElapsedText,
  threadAgentsSheetSummary,
  type ThreadAgentElapsed,
  type ThreadAgentRow,
  type ThreadAgentsEntry,
  type ThreadAgentsSheetModel,
  type ThreadAgentSection,
  type ThreadAgentsSheetInput,
  type ThreadAgentTone,
} from "@ryco/mobile-core/features/thread/model/threadAgentsSheetModel";
import {
  chooseThreadAgentsSheetTask,
  closeThreadAgentsSheet,
  isThreadAgentsSheetMounted,
  openThreadAgentsSheet,
  THREAD_AGENTS_SHEET_CLOSED,
  threadAgentsSheetDismissed,
  type ThreadAgentsSheetState,
} from "./threadAgentsSheetState";

const DOT_CLASS: Readonly<Record<ThreadAgentTone, string>> = {
  working: "bg-accent",
  attention: "bg-warning",
  done: "bg-success",
  failed: "bg-danger-foreground",
  muted: "bg-foreground-tertiary",
};

const STATUS_TEXT_CLASS: Readonly<Record<ThreadAgentTone, string>> = {
  working: "text-accent-strong",
  attention: "text-warning",
  done: "text-foreground-tertiary",
  failed: "text-danger-foreground",
  muted: "text-foreground-tertiary",
};

const NO_CHILDREN: ReadonlyArray<SidebarThreadSummary> = [];

/**
 * A row's time as text, current to the shared second clock while it works. Only a working
 * row listens, so the clock runs only while the sheet shows one (offline, none does).
 */
function useThreadAgentElapsedText(elapsed: ThreadAgentElapsed | null): string | null {
  const live = elapsed?.kind === "live";
  const nowMs = useSecondClock(live);
  return threadAgentElapsedText(elapsed, nowMs);
}

/** Everything the sheet lists that does not tick: the chat's agents and its delegated tasks. */
function useThreadAgentsSource(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly thread: Thread | undefined;
  readonly agentControlProposals: ReadonlyArray<AgentControlProposalView>;
}): Pick<ThreadAgentsSheetInput, "panel" | "delegatedChildren" | "completionReturns"> {
  const activities = input.thread?.activities;
  // The liveness word, not the session: a session update that keeps it never re-derives.
  const sessionLive = isThreadAgentSessionLive(input.thread?.session);
  const parentTurnState = input.thread?.latestTurn?.state ?? null;
  // The same fold-and-derive composition as web's Agents panel, skipped while the chat's
  // activities hold nothing an agent derives from (most chats, on every streamed update).
  const panel = useMemo(() => {
    if (activities === undefined || !hasThreadAgentActivity(activities)) {
      return emptyAgentPanelModel();
    }
    return deriveThreadAgentPanelModel({
      activities,
      transcriptSubagents: deriveThreadSubagents(activities, { sessionLive, parentTurnState }),
      sessionLive,
    });
  }, [activities, parentTurnState, sessionLive]);
  // Shallow: without the parent's shell the store answers with a fresh array each time.
  const childRows = useThreadsVisibleWhileSharing(
    useStore(
      useShallow((state) =>
        selectDelegatedChildThreadsForThreadRef(
          state,
          scopeThreadRef(input.environmentId, input.threadId),
        ),
      ),
    ),
  );
  const delegatedChildren = useMemo(() => {
    const full = childRows.filter(
      (thread): thread is SidebarThreadSummary => !isArchivedThreadStub(thread),
    );
    return full.length > 0 ? full : NO_CHILDREN;
  }, [childRows]);
  // Where each delegated task's result to this chat stands, as web's dock reads it.
  const completionReturns = useMemo(
    () => selectCompletionReturnsByChildThreadId(input.agentControlProposals, input.threadId),
    [input.agentControlProposals, input.threadId],
  );
  return { panel, delegatedChildren, completionReturns };
}

/** One agent or delegated task: what it is, its status and time, and what it is doing. */
export function ThreadAgentRowView(props: {
  readonly row: ThreadAgentRow;
  /** A hairline above every row but a card's first. */
  readonly divided: boolean;
  readonly expanded: boolean;
  readonly stopping: boolean;
  readonly onPress: () => void;
  readonly onStop: () => void;
  /** Sends the agent a message; present on an expanded agent that can read one. */
  readonly onMessage?: ((text: string) => Promise<void>) | undefined;
}) {
  const iconColor = useThemeColor("--color-icon-muted");
  const { row } = props;
  const opensThread = row.childThreadId !== null;
  const details = props.expanded ? row.details : null;
  // The row, not the sheet, re-renders as its time ticks: its spoken label carries the time too.
  const elapsed = useThreadAgentElapsedText(row.elapsed);
  const meta = [row.statusLabel, elapsed].filter(Boolean).join(" · ");
  return (
    <View className={cn(props.divided && "border-t border-border")}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${row.label}. ${meta}.${row.activity ? ` ${row.activity}.` : ""}`}
        accessibilityHint={
          opensThread ? "Opens the task" : props.expanded ? "Hides details" : "Shows details"
        }
        accessibilityState={opensThread ? undefined : { expanded: props.expanded }}
        onPress={props.onPress}
        className="min-h-14 flex-row items-start gap-3 px-4 py-3 active:bg-subtle"
      >
        <View className={cn("mt-1.5 h-2 w-2 rounded-full", DOT_CLASS[row.tone])} />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-2">
            <Text className="shrink text-sm font-ryco-medium text-foreground" numberOfLines={1}>
              {row.label}
            </Text>
            {row.role ? (
              <Text className="shrink-0 text-2xs text-foreground-tertiary" numberOfLines={1}>
                {row.role}
              </Text>
            ) : null}
            <View className="flex-1" />
            <Text className={cn("shrink-0 text-2xs font-ryco-medium", STATUS_TEXT_CLASS[row.tone])}>
              {meta}
            </Text>
          </View>
          {row.activity ? (
            <Text
              className={cn(
                "text-xs",
                row.activityFailed ? "text-danger-foreground" : "text-foreground-muted",
              )}
              numberOfLines={props.expanded ? undefined : 2}
            >
              {row.activity}
            </Text>
          ) : null}
        </View>
        <SymbolView
          name={opensThread ? "chevron.right" : props.expanded ? "chevron.up" : "chevron.down"}
          size={11}
          tintColor={iconColor as string}
          type="monochrome"
        />
      </Pressable>
      {details ? (
        <View className="gap-1.5 px-4 pb-3 pl-9">
          {details.title ? (
            <Text className="text-xs text-foreground-secondary" selectable>
              {details.title}
            </Text>
          ) : null}
          {details.facts.length > 0 ? (
            <Text className="text-2xs text-foreground-tertiary">{details.facts.join(" · ")}</Text>
          ) : null}
          {details.recentActivity.map((line) => (
            <Text
              key={`${line.at}\u0000${line.summary}`}
              className="font-mono text-2xs text-foreground-tertiary"
              numberOfLines={2}
            >
              {line.summary}
            </Text>
          ))}
          {details.outcome && details.outcome.text !== row.activity ? (
            <Text
              className={cn(
                "text-xs",
                details.outcome.failed ? "text-danger-foreground" : "text-foreground-muted",
              )}
              selectable
            >
              {details.outcome.text}
            </Text>
          ) : null}
        </View>
      ) : null}
      {props.expanded && row.message && props.onMessage ? (
        <View className="px-4 pb-3 pl-9">
          <AgentMessageBox agentLabel={row.label} send={props.onMessage} />
        </View>
      ) : null}
      {row.stop ? (
        <View className="flex-row px-4 pb-3 pl-9">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Stop ${row.label}`}
            accessibilityHint="Stops this agent only. The task keeps running."
            disabled={props.stopping}
            onPress={props.onStop}
            className="flex-row items-center gap-1.5 rounded-full border border-border px-3 py-1 active:bg-subtle disabled:opacity-40"
          >
            <SymbolView
              name="stop.fill"
              size={10}
              tintColor={iconColor as string}
              type="monochrome"
            />
            <Text className="text-xs font-ryco-medium text-foreground">
              {props.stopping ? "Stopping…" : "Stop"}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function SectionView(props: {
  readonly section: ThreadAgentSection;
  readonly expandedKeys: ReadonlySet<string>;
  /** Whether a stop for the row's agent is on its way. */
  readonly isStopping: (row: ThreadAgentRow) => boolean;
  readonly onRowPress: (row: ThreadAgentRow) => void;
  readonly onStop: (row: ThreadAgentRow, stop: SubagentStopIdentity) => void;
  readonly onMessage: (identity: SubagentMessageIdentity, text: string) => Promise<void>;
}) {
  return (
    <View className="gap-2">
      <View className="flex-row items-baseline gap-2 px-1">
        <Text className="shrink text-sm font-ryco-medium text-foreground-muted" numberOfLines={1}>
          {props.section.title}
        </Text>
        {props.section.status ? (
          <Text className="text-xs text-foreground-tertiary">{props.section.status}</Text>
        ) : null}
      </View>
      <View className="overflow-hidden rounded-2xl bg-card">
        {props.section.rows.map((row, index) => (
          <ThreadAgentRowView
            key={row.key}
            row={row}
            divided={index > 0}
            expanded={props.expandedKeys.has(row.key)}
            stopping={props.isStopping(row)}
            onPress={() => props.onRowPress(row)}
            onMessage={row.message ? (text) => props.onMessage(row.message!, text) : undefined}
            onStop={() => {
              if (row.stop) props.onStop(row, row.stop);
            }}
          />
        ))}
      </View>
    </View>
  );
}

export interface ThreadAgentsControl {
  readonly model: ThreadAgentsSheetModel;
  /** The way into the sheet; null while the chat set no agents working. */
  readonly entry: ThreadAgentsEntry | null;
  readonly open: () => void;
  /** The sheet itself: render it once, anywhere on the screen. */
  readonly sheet: ReactNode;
}

/**
 * Everything a chat set working: provider subagents (Claude subagents, Codex collaboration
 * agents, workflow members) with live elapsed time and status, and the Ryco tasks it delegated,
 * which open their own thread (Back returns here). The screen shows `entry` where it fits (the
 * floating status row) and renders `sheet` once. Its sheet and expanded rows are kept per chat,
 * so a screen a link retargets to another chat starts that chat's closed and folded.
 */
const NO_EXPANDED_ROWS: ReadonlySet<string> = new Set();

export function useThreadAgents(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly thread: Thread | undefined;
  readonly environment: InboxEnvironment | null;
  /** The node takes changes now: Stop is offered only then. */
  readonly stopReady: boolean;
  /** The screen shows a cached or degraded snapshot (its header reads Offline). */
  readonly offline: boolean;
  /** The chat's Agent Control proposals, which carry its delegated tasks' result returns. */
  readonly agentControlProposals: ReadonlyArray<AgentControlProposalView>;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const source = useThreadAgentsSource(props);
  // Kept per chat: a screen retargeted to another chat (by a link) reads its sheet as closed.
  const sheetThreadKey = `${props.environmentId}\u0000${props.threadId}`;
  const [sheetEntry, setSheetEntry] = useState({
    key: sheetThreadKey,
    sheet: THREAD_AGENTS_SHEET_CLOSED,
  });
  const sheet = sheetEntry.key === sheetThreadKey ? sheetEntry.sheet : THREAD_AGENTS_SHEET_CLOSED;
  const setSheet = (
    next: ThreadAgentsSheetState | ((current: ThreadAgentsSheetState) => ThreadAgentsSheetState),
  ) =>
    setSheetEntry((current) => {
      const shown = current.key === sheetThreadKey ? current.sheet : THREAD_AGENTS_SHEET_CLOSED;
      return { key: sheetThreadKey, sheet: typeof next === "function" ? next(shown) : next };
    });
  const [expandedEntry, setExpandedEntry] = useState<{
    readonly key: string;
    readonly rows: ReadonlySet<string>;
  }>(() => ({ key: sheetThreadKey, rows: NO_EXPANDED_ROWS }));
  const expandedKeys = expandedEntry.key === sheetThreadKey ? expandedEntry.rows : NO_EXPANDED_ROWS;
  const runtimeSessionId = props.thread?.session?.runtimeSessionId ?? null;
  const model = useMemo(
    () =>
      buildThreadAgentsSheetModel({
        ...source,
        environment: props.environment ?? undefined,
        runtimeSessionId,
        stopReady: props.stopReady,
        offline: props.offline,
      }),
    [props.environment, props.offline, props.stopReady, runtimeSessionId, source],
  );
  const entry = buildThreadAgentsEntry(model);
  const hasAgents = entry !== null;
  // A chat that runs out of agents closes the sheet, so its next agent never reopens it.
  useEffect(() => {
    if (!hasAgents) {
      setSheetEntry((current) => ({
        key: current.key,
        sheet: closeThreadAgentsSheet(current.sheet),
      }));
    }
  }, [hasAgents]);
  // A stop stays pending, across sheets and reopenings, until its agent settles or it times out.
  const threadRef = useMemo(
    () => scopeThreadRef(props.environmentId, props.threadId),
    [props.environmentId, props.threadId],
  );
  const stopKeys = model.sections
    .flatMap((section) => section.rows)
    .flatMap((row) => (row.stop ? [subagentStopKey(threadRef, row.stop)] : []));
  const shownStopKeys = sheet.open ? stopKeys.join("\n") : "";
  const pendingStopKeys = useSyncExternalStore(subagentStopRequests.subscribe, () =>
    stopKeys.filter((key) => subagentStopRequests.isPending(key)).join("\n"),
  );
  // A stop that times out is reported only while its Stop shows.
  useEffect(() => {
    if (shownStopKeys === "") return undefined;
    const unwatch = shownStopKeys.split("\n").map((key) => subagentStopRequests.watch(key));
    return () => {
      for (const stopWatching of unwatch) stopWatching();
    };
  }, [shownStopKeys]);

  const close = () => setSheet(closeThreadAgentsSheet);
  const onRowPress = (row: ThreadAgentRow) => {
    if (row.childThreadId !== null) {
      // iOS reports the sheet gone (`onDismiss`); the task opens then, not under its slide.
      const next = chooseThreadAgentsSheetTask(row.childThreadId, Platform.OS === "ios");
      setSheet(next.state);
      if (next.openNow !== null) props.onOpenThread(next.openNow);
      return;
    }
    setExpandedEntry((current) => {
      const next = new Set(current.key === sheetThreadKey ? current.rows : NO_EXPANDED_ROWS);
      if (!next.delete(row.key)) next.add(row.key);
      return { key: sheetThreadKey, rows: next };
    });
  };
  const onDismiss = () => {
    const next = threadAgentsSheetDismissed(sheet);
    setSheet(next.state);
    if (next.openNow !== null) props.onOpenThread(next.openNow);
  };
  const isStopping = (row: ThreadAgentRow) =>
    row.stop !== null && pendingStopKeys.split("\n").includes(subagentStopKey(threadRef, row.stop));
  const onStop = (_row: ThreadAgentRow, stop: SubagentStopIdentity) => {
    startSubagentStop({
      registry: subagentStopRequests,
      key: subagentStopKey(threadRef, stop),
      send: () =>
        stopThreadSubagent(ensureEnvironmentApi(props.environmentId), props.threadId, stop),
      alert: ({ title, message }) => Alert.alert(title, message),
    });
  };

  const onMessage = (identity: SubagentMessageIdentity, text: string) =>
    sendSubagentMessage(props.environmentId, props.threadId, identity, text);

  const sheetElement = !isThreadAgentsSheetMounted(sheet, hasAgents) ? null : (
    <>
      <Modal
        visible={sheet.open}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={close}
        onDismiss={onDismiss}
      >
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          className="flex-1 bg-screen"
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingTop: 12,
            paddingBottom: 40,
            gap: 18,
          }}
        >
          <View className="flex-row items-center gap-3">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close agents"
              onPress={close}
              className="h-11 min-w-11 items-center justify-center rounded-full px-2 active:bg-subtle"
            >
              <Text className="text-base font-ryco-medium text-foreground">Done</Text>
            </Pressable>
            <Text className="flex-1 text-center text-lg font-ryco-bold text-foreground">
              Agents
            </Text>
            <View className="h-11 min-w-11" />
          </View>
          <Text className="px-1 text-xs text-foreground-tertiary">
            {threadAgentsSheetSummary(model)}
          </Text>
          {model.sections.map((section) => (
            <SectionView
              key={section.key}
              section={section}
              expandedKeys={expandedKeys}
              isStopping={isStopping}
              onRowPress={onRowPress}
              onStop={onStop}
              onMessage={onMessage}
            />
          ))}
        </ScrollView>
      </Modal>
    </>
  );
  return {
    model,
    entry,
    open: () => setSheet(openThreadAgentsSheet()),
    sheet: sheetElement,
  };
}

/** Queues `text` for the agent's next step on the node; rejects with the node's reason. */
async function sendSubagentMessage(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  identity: SubagentMessageIdentity,
  text: string,
): Promise<void> {
  const message = ensureEnvironmentApi(environmentId).orchestration.messageBackgroundTask;
  if (!message) throw new Error("This machine can't send messages to agents.");
  await message(subagentMessageRequest(threadId, identity, text));
}
