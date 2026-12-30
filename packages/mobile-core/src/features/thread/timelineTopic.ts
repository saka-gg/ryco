import { i18n } from "@ryco/client-runtime/i18n";
import { mobileGitMessages } from "@ryco/client-runtime/i18n/messages/mobileGit";
import { mobileThreadExtrasMessages } from "@ryco/client-runtime/i18n/messages/mobileThreadExtras";
import {
  selectFilesRevertSupported,
  type ForkOriginTimelineEntry,
  type TimelineEntry,
} from "@ryco/client-runtime/state/session";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  isThreadHiddenWhileSharing,
  selectSidebarThreadSummaryByRef,
  selectThreadAvailabilityByRef,
  useStore,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import { startingIntegrationOf } from "@ryco/client-runtime/state/threads/interThreadMessage";
import type { MessageId, ServerProvider } from "@ryco/contracts";
import { checkpointChangedFileCount } from "@ryco/shared/checkpointFiles";

import type { TopicSource } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import {
  mergeOptimisticMessages,
  type OptimisticUserMessage,
} from "../composer/model/optimisticUserMessagesModel.ts";
import type { threadContract, ThreadParams, WireRow } from "./contract.ts";
import { createForkableReplies } from "./forkOffer.ts";
import { copyableReplyIds } from "./model/copyableReplies.ts";
import { buildForkOriginRowModel } from "./model/forkOriginRowModel.ts";
import {
  buildThreadTimelineRows,
  createThreadTimelineRowKeeper,
  type ThreadTimelineRow,
} from "./model/threadActivityFold.ts";
import { deriveThreadCachedView } from "./model/threadCachedViewModel.ts";
import {
  actionableThreadPlanId,
  revertTurnCountByUserMessageIdOf,
  undoTurnCountByReplyIdOf,
} from "./model/threadDetailModel.ts";
import { createThreadListRowAnnotator } from "./model/threadTimelineList.ts";
import { createThreadTimelineBuilder } from "./model/threadTimelineModel.ts";
import { createThreadReader } from "./reader.ts";
import type { ThreadServices } from "./services.ts";
import { threadTexts } from "./texts.ts";
import { createRowWire } from "./timelineRows.ts";

type WireMessage = NonNullable<WireRow["message"]>;
const words = () => i18n.translator(i18n.getSnapshot(), mobileGitMessages);

const NO_ENTRIES: ReadonlyArray<TimelineEntry> = [];
const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const NO_THREAD_MESSAGES: Thread["messages"] = [];
const NO_MESSAGES: ReadonlySet<MessageId> = new Set();
/** Which folds are open is the app's state; the rows carry every step either way. */
const NO_FOLDS: ReadonlySet<string> = new Set();

const OLDER_LABELS = {
  idle: "Load earlier history",
  loading: "Loading earlier history…",
  failed: "Retry earlier history",
} as const;

/**
 * The steered message the running turn has shown nothing after. The machine confirms such a message
 * at once, but the agent reads it only at its next step.
 */
function steerWaitingForItsTurn(
  rows: ReadonlyArray<ThreadTimelineRow>,
  runningTurnId: string | null,
): MessageId | null {
  const last = rows.at(-1);
  if (runningTurnId === null || last?.kind !== "entry" || last.entry.kind !== "message") {
    return null;
  }
  const { message } = last.entry;
  return message.dispatchMode === "steer" && message.turnId === runningTurnId ? message.id : null;
}

function lastSentRowId(rows: ReadonlyArray<WireRow>): string | null {
  return rows.findLast((row) => row.kind === "user")?.id ?? null;
}

export function timelineTopic(
  services: ThreadServices,
  params: ThreadParams,
): TopicSource<(typeof threadContract)["topics"]["timeline"]> {
  const reader = createThreadReader(services, params);
  const buildTimeline = createThreadTimelineBuilder();
  const keepRows = createThreadTimelineRowKeeper();
  const annotate = createThreadListRowAnnotator();
  const wire = createRowWire();

  const feedRows = derived(
    (input: {
      readonly entries: ReadonlyArray<TimelineEntry>;
      readonly runningTurnId: string | null;
    }): ReadonlyArray<ThreadTimelineRow> =>
      keepRows(
        buildThreadTimelineRows({
          ...input,
          expandedFoldIds: NO_FOLDS,
          now: new Date().toISOString(),
        }),
      ),
  );
  const workCreatedAt = derived(
    (input: { readonly entries: ReadonlyArray<TimelineEntry> }) =>
      new Map(
        input.entries.flatMap((entry) =>
          entry.kind === "work" ? [[entry.entry.id, entry.createdAt] as const] : [],
        ),
      ),
  );
  /** The chat with what this phone sent and the machine has not echoed yet. */
  const withPending = derived(
    ({
      thread,
      pending,
    }: {
      readonly thread: Thread | undefined;
      readonly pending: ReadonlyArray<OptimisticUserMessage> | undefined;
    }) => {
      if (!thread) return undefined;
      const messages = mergeOptimisticMessages(thread.messages, pending);
      return messages === thread.messages ? thread : { ...thread, messages: [...messages] };
    },
  );
  const editable = derived((input: Parameters<typeof revertTargets>[0]) => revertTargets(input));
  const undoable = derived((input: Parameters<typeof undoTargets>[0]) => undoTargets(input));

  const changesByReply = derived(
    ({
      summaries,
      t,
    }: {
      readonly summaries: Thread["turnDiffSummaries"] | undefined;
      readonly t: ReturnType<typeof words>;
    }) =>
      new Map<string, NonNullable<WireMessage["changes"]>>(
        (summaries ?? []).flatMap((summary) => {
          const count = checkpointChangedFileCount(summary);
          const { assistantMessageId, checkpointTurnCount } = summary;
          return assistantMessageId && checkpointTurnCount && count > 0
            ? [
                [
                  assistantMessageId,
                  { scope: `${checkpointTurnCount}`, label: t("thread.changes", { count }) },
                ] as const,
              ]
            : [];
        }),
      ),
  );

  const copyable = derived((input: Parameters<typeof copyableReplyIds>[0]) =>
    copyableReplyIds(input),
  );

  const forkable = createForkableReplies(services, reader);

  const { sharingMode } = services.core.settings;

  const forkOrigin = (marker: ForkOriginTimelineEntry) => {
    const ref = scopeThreadRef(reader.environmentId, marker.sourceThreadId);
    const model = buildForkOriginRowModel({
      marker,
      source: selectThreadAvailabilityByRef(useStore.getState(), ref),
      originConnected:
        marker.origin !== undefined &&
        services.readApi(marker.origin.sourceEnvironmentId) !== undefined,
    });
    const privacy = sharingMode.privacy();
    if (!privacy.active) return model;
    const summary = selectSidebarThreadSummaryByRef(useStore.getState(), ref);
    // Of a source that is not here (any more) nobody can say whether it is private.
    if (summary && !isThreadHiddenWhileSharing(summary, privacy)) return model;
    const withoutTitle = (text: string) =>
      text.replace(`“${marker.sourceTitle}”`, () => threadTexts.read()("fork.privateSource"));
    return {
      ...model,
      headline: withoutTitle(model.headline),
      accessibilityLabel: withoutTitle(model.accessibilityLabel),
      sourceThreadId: null,
      sourceMessageId: null,
    };
  };

  /** Whether the chat was a temporary one when this screen last saw it. */
  let wasTemporary = false;

  return {
    read: () => {
      const view = reader.read();
      const { thread, chrome } = view;
      const composer = services.composer.read();
      const built = buildTimeline(
        withPending({ thread, pending: composer?.pendingMessages(reader.key) }),
      );
      const entries = built?.timeline ?? NO_ENTRIES;
      const flags = {
        forkableMessageIds: forkable(view),
        highlightedMessageId: null,
        editableMessageIds: editable({
          offered: view.revertOffered && composer !== null,
          messages: chrome?.messages,
          turnDiffSummaries: chrome?.turnDiffSummaries,
        }),
        undoableMessageIds: undoable({
          offered: view.revertOffered && selectFilesRevertSupported(view.config),
          turnDiffSummaries: chrome?.turnDiffSummaries,
        }),
        actionablePlanId: actionableThreadPlanId(
          thread,
          view.canTakeTurn && built?.viewModel.pendingUserInputs.length === 0,
        ),
      };
      const createdAt = workCreatedAt({ entries });
      const changes = changesByReply({
        summaries: chrome?.turnDiffSummaries,
        t: words(),
      });
      const rows = feedRows({ entries, runningTurnId: view.runningTurnId });
      const waitingSteerId = steerWaitingForItsTurn(rows, view.runningTurnId);
      const lists = wire(
        annotate(rows, flags),
        {
          isSending: (messageId) => composer?.isSending(reader.key, messageId) === true,
          pickupLabelOf: ({ id }) =>
            id === waitingSteerId ? threadTexts.read()("steer.pickup") : null,
          startedByOf: (message) => {
            const integration = startingIntegrationOf(message);
            return (
              integration && threadTexts.read()("message.startedBy", { name: integration.name })
            );
          },
          changesOf: (messageId) => changes.get(messageId) ?? null,
          copyableReplies: copyable({
            messages: thread?.messages ?? NO_THREAD_MESSAGES,
            latestTurn: thread?.latestTurn ?? null,
            session: thread?.session ?? null,
          }),
          providers: view.config?.providers ?? NO_PROVIDERS,
          forkOrigin,
        },
        (fold) => createdAt.get(fold.rows[0]?.id ?? "") ?? "",
      );

      const cached = deriveThreadCachedView({
        ...view.cachedInput,
        hasMessages: lists.rows.length > 0,
      });
      const phase =
        view.availability === "missing" ? "missing" : view.detailLoaded ? "ready" : "loading";
      if (view.summary) wasTemporary = view.summary.temporary !== undefined;
      const load = view.environmentState?.threadHistoryLoadByThreadId?.[reader.threadId]?.messages;
      const loading = load?.status === "loading";
      const failed = load?.status === "error";
      const working = view.runningTurnId !== null || (view.running && !cached.headerForcedOffline);
      return {
        state: {
          phase,
          emptyState:
            phase === "missing"
              ? missingState(wasTemporary)
              : lists.rows.length > 0
                ? null
                : {
                    title: thread?.title.trim() || "Loading task",
                    detail:
                      cached.emptyStateDetail ??
                      (phase === "ready"
                        ? "No messages yet. Send one to get started."
                        : "Syncing the conversation from the node."),
                  },
          older: {
            available: view.hasOlderMessages,
            loading,
            failed,
            label: loading
              ? OLDER_LABELS.loading
              : failed
                ? OLDER_LABELS.failed
                : OLDER_LABELS.idle,
          },
          live: {
            working,
            turnId: view.runningTurnId,
            runningSince: working
              ? (thread?.latestTurn?.startedAt ?? thread?.latestTurn?.requestedAt ?? null)
              : null,
            arriving: working && lists.rows.at(-1)?.streaming === true,
            lastSentRowId: lastSentRowId(lists.rows),
          },
        },
        lists,
      };
    },
    subscribe: (onChange) => {
      const release = reader.retain(true);
      const stop = subscribeAll(
        [reader.subscribe, sharingMode.subscribe, threadTexts.subscribe],
        onChange,
      );
      return () => {
        stop();
        release();
      };
    },
  };
}

/** Only a chat that this screen saw as temporary is said to have gone the way those go. */
function missingState(wasTemporary: boolean) {
  const t = i18n.translator(i18n.getSnapshot(), mobileThreadExtrasMessages);
  return wasTemporary
    ? { title: t("gone.temporaryTitle"), detail: t("gone.temporaryDetail") }
    : { title: t("gone.title"), detail: t("gone.detail") };
}

function revertTargets(input: {
  readonly offered: boolean;
  readonly messages: Parameters<typeof revertTurnCountByUserMessageIdOf>[0];
  readonly turnDiffSummaries: Parameters<typeof revertTurnCountByUserMessageIdOf>[1];
}): ReadonlySet<MessageId> {
  return input.offered
    ? new Set(revertTurnCountByUserMessageIdOf(input.messages, input.turnDiffSummaries).keys())
    : NO_MESSAGES;
}

function undoTargets(input: {
  readonly offered: boolean;
  readonly turnDiffSummaries: Parameters<typeof undoTurnCountByReplyIdOf>[0] | undefined;
}): ReadonlySet<MessageId> {
  return input.offered && input.turnDiffSummaries
    ? new Set(undoTurnCountByReplyIdOf(input.turnDiffSummaries).keys())
    : NO_MESSAGES;
}
