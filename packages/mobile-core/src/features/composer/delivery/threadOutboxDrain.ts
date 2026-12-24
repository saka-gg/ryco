import {
  appAtomRegistry,
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
  wsConnectionOpenedCountAtom,
  wsConnectionStatusAtom,
} from "@ryco/client-runtime/rpc";
import { scopeThreadRef, scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  captureReviewedSendReadiness,
  commitSendTurnDispatch,
  composeOutgoingPrompt,
  type CommitSendTurnDispatchInput,
} from "@ryco/client-runtime/state/composer";
import {
  followUpSendWaitsForServerQueue,
  readQueueThreadView,
  selectServerFollowUpQueueWaiting,
  type QueueEnvironmentReadiness,
  type QueueSendHooks,
} from "@ryco/client-runtime/state/message-queue";
import {
  selectSubscribedClaudeReviewState,
  selectThreadByRef,
  useStore,
} from "@ryco/client-runtime/state/threads";
import type { CommandId, EnvironmentApi, EnvironmentId, ScopedThreadRef } from "@ryco/contracts";
import { DEFAULT_AGENT_TOKEN_MODE, ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";

import type { EnvironmentConnectionReading } from "../../../connection/environmentApis.ts";
import {
  readEnvironmentMutationReady,
  readEnvironmentShellLive,
} from "../../../connection/environmentMutationReady.ts";
import { mobileHostedConnectionsStore } from "../../../connection/hostedConnectionCoordinator.ts";
import { readNodeMethodCapability } from "../../../connection/nodeMethodCapability.ts";
import { turnTitleSeed, type QueuedThreadMessage } from "../model/threadOutboxModel.ts";
import { buildDispatchAttachments } from "./dispatchAttachments.ts";
import { readServerFollowUpQueueSupported, type FollowUpQueue } from "./followUpQueue.ts";
import type { ThreadOutbox, ThreadOutboxDrainState } from "./threadOutbox.ts";

/** setTimeout's largest delay; a later release re-arms after the next pass. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/**
 * Keeps ONE wake timer for the earliest usage-limit hold release among queued threads:
 * the hold ends by time alone, with no store change to trigger a drain. Exported for
 * testing.
 */
export function createOutboxLimitWake(deps: {
  readonly run: () => void;
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}): { sync(releaseAtMs: number | null, nowMs: number): void } {
  let current: { readonly atMs: number; readonly handle: unknown } | null = null;
  return {
    sync(releaseAtMs, nowMs) {
      if (current !== null && current.atMs === releaseAtMs) return;
      if (current !== null) deps.clearTimeout(current.handle);
      current = null;
      if (releaseAtMs === null) return;
      const delay = Math.min(Math.max(0, releaseAtMs - nowMs), MAX_TIMER_DELAY_MS);
      current = {
        atMs: releaseAtMs,
        handle: deps.setTimeout(() => {
          current = null;
          deps.run();
        }, delay),
      };
    },
  };
}

/**
 * Drain the outbox whenever the threads store changes — a message that waited
 * because its thread was mid-turn (§3-14) must be delivered when that thread
 * SETTLES (latestTurn no longer running / pending cleared), not only on the next
 * socket reconnect. Returns an unsubscribe. Exported for testing; the debounce
 * coalesces the store's per-event notifications. A change while the outbox is
 * empty schedules nothing: the store changes every frame while a reply streams,
 * and a pass over an empty outbox has nothing to deliver. Whether it holds
 * messages is read at each change, so the first change after a message is
 * queued schedules the drain, as before.
 */
export function subscribeOutboxSettleDrain(
  runDrain: () => void,
  debounceMs: number,
  hasMessages: () => boolean,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = useStore.subscribe(() => {
    if (timer !== null || !hasMessages()) return;
    timer = setTimeout(() => {
      timer = null;
      runDrain();
    }, debounceMs);
  });
  return () => {
    if (timer !== null) clearTimeout(timer);
    unsubscribe();
  };
}

/**
 * Keeps a thread-detail subscription for every thread with outbox messages
 * whose environment is mutation-ready. Detail is required for dedupe (a
 * projected queued message) and for start-failure acks, so without it an
 * off-screen queue would wait on `detail`. Released when the thread has no
 * messages or its environment is not ready. Exported for testing.
 */
export function createThreadOutboxDetailRetention(deps: {
  readonly listMessages: () => ReadonlyArray<QueuedThreadMessage>;
  readonly isEnvironmentReady: (environmentId: ScopedThreadRef["environmentId"]) => boolean;
  readonly retain: (ref: ScopedThreadRef) => () => void;
}): { sync(): void; dispose(): void } {
  const retains = new Map<string, () => void>();
  return {
    sync() {
      const wanted = new Map<string, ScopedThreadRef>();
      for (const message of deps.listMessages()) {
        if (!deps.isEnvironmentReady(message.environmentId)) continue;
        const ref = scopeThreadRef(message.environmentId, message.threadId);
        wanted.set(scopedThreadKey(ref), ref);
      }
      for (const [key, release] of retains) {
        if (wanted.has(key)) continue;
        retains.delete(key);
        release();
      }
      for (const [key, ref] of wanted) {
        if (!retains.has(key)) retains.set(key, deps.retain(ref));
      }
    },
    dispose() {
      for (const release of retains.values()) release();
      retains.clear();
    },
  };
}

export interface ThreadOutboxDrainServices {
  readonly outbox: ThreadOutbox;
  readonly followUps: FollowUpQueue;
  readonly ensureEnvironmentApi: (environmentId: EnvironmentId) => EnvironmentApi;
  /** The machine's connection, whose identity a reviewed send must still find when it goes out. */
  readonly readConnection: (environmentId: EnvironmentId) => EnvironmentConnectionReading | null;
  readonly retainThreadDetail: (ref: ScopedThreadRef) => () => void;
  readonly newCommandId: () => CommandId;
  readonly isClaudeResumeReviewEnabled: () => boolean;
  readonly claudeCacheReview: NonNullable<CommitSendTurnDispatchInput["claudeCacheReview"]>;
  readonly confirmStopBackgroundWork: NonNullable<
    CommitSendTurnDispatchInput["confirmStopBackgroundWork"]
  >;
}

export type ThreadOutboxDrain = ReturnType<typeof createThreadOutboxDrain>;

/**
 * Delivers the outbox: a service of the app, not of a screen. `start` loads the stored queue and
 * drains it, then again whenever something a queued message waits for may have changed: a
 * machine's socket opened, its Hub session became ready, a thread settled, a machine's config landed, a usage limit ended.
 */
export function createThreadOutboxDrain({
  outbox,
  followUps,
  ensureEnvironmentApi,
  readConnection,
  retainThreadDetail,
  newCommandId,
  isClaudeResumeReviewEnabled,
  claudeCacheReview,
  confirmStopBackgroundWork,
}: ThreadOutboxDrainServices) {
  /**
   * Whether the drain may trust this environment's rows and mutate it. The gate
   * consults the THREAD's environment: with several nodes connected, the global
   * status reflects whichever socket wrote last, and a queued message for an
   * offline node would be judged drainable because a different node happens to
   * be connected. A machine reached through the Hub also needs its own session to
   * allow the command: its shell can be live before the session is.
   */
  function readThreadOutboxEnvironment(environmentId: EnvironmentId): QueueEnvironmentReadiness {
    return {
      // Readiness is the shared reading (`environmentMutationReady.ts`): cached rows are not
      // evidence of what the node holds now.
      shellLive: readEnvironmentShellLive(environmentId),
      mutationReady:
        readEnvironmentMutationReady(environmentId) &&
        readNodeMethodCapability(
          readConnection(environmentId),
          environmentId,
          ORCHESTRATION_WS_METHODS.dispatchCommand,
        ).allowed,
      // A node that keeps follow-up queues itself takes the outbox's messages into its queue.
      ...(readServerFollowUpQueueSupported(environmentId) ? { serverQueue: true } : {}),
    };
  }

  // §3-14: dispatch a queued turn for an EXISTING thread through the runtime send
  // path. The queued item carries its own composer settings (captured at enqueue);
  // a message missing them cannot be sent and is dropped by the drain caller.
  // Exported for testing.
  async function sendQueuedThreadMessage(
    message: QueuedThreadMessage,
    hooks: QueueSendHooks,
  ): Promise<void> {
    if (!message.modelSelection || !message.runtimeMode || !message.interactionMode) {
      throw new Error("Queued message is missing composer settings.");
    }
    const api = ensureEnvironmentApi(message.environmentId);
    const turnAttachments = buildDispatchAttachments(message.attachments);
    const threadRef = scopeThreadRef(message.environmentId, message.threadId);
    const thread = selectThreadByRef(useStore.getState(), threadRef);
    await commitSendTurnDispatch({
      claudeCacheReview,
      // Asked like the Claude resume review: a cancelled choice holds the message for an
      // explicit retry instead of dropping it (see the outbox's sendHead).
      confirmStopBackgroundWork,
      // The drain retains the queued thread's detail subscription, so the Claude
      // resume review can judge the subscribed state and skip the window read.
      readSubscribedClaudeReviewState: () =>
        selectSubscribedClaudeReviewState(useStore.getState(), threadRef),
      skipClaudeResumeReview: () => !isClaudeResumeReviewEnabled(),
      sourceProviderDriver: thread?.session?.provider,
      providerDriver:
        readEnvironmentServerConfig(message.environmentId)?.providers.find(
          (provider) => provider.instanceId === message.modelSelection?.instanceId,
        )?.driver ?? null,
      assertMutationReady: captureReviewedSendReadiness(message.environmentId, () =>
        readConnection(message.environmentId),
      ),
      api,
      threadId: message.threadId,
      isFirstMessage: false,
      isServerThread: true,
      title: turnTitleSeed(thread?.title, message.text),
      messageId: message.messageId,
      outgoingMessageText:
        composeOutgoingPrompt({ prompt: message.text }) || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      turnAttachments,
      modelSelection: message.modelSelection,
      runtimeMode: message.runtimeMode,
      interactionMode: message.interactionMode,
      tokenMode: message.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
      bootstrap: undefined,
      sourceControlContexts: [],
      createdAt: message.createdAt,
      newCommandId,
      beginLocalDispatch: () => {},
      onBeforeTurnStart: hooks.onBeforeTurnStart,
      persistThreadSettingsForNextTurn: () => Promise.resolve(),
    });
  }

  /**
   * Whether a message for the thread must wait behind the node's follow-up queue: the node is
   * about to send its head (its dispatch leaves the session ready while it starts), or an add of
   * this device is still on its way. A turn start now would jump ahead of them.
   */
  function readServerFollowUpQueueWaiting(ref: ScopedThreadRef): boolean {
    return followUpSendWaitsForServerQueue({
      serverQueueSupported: readServerFollowUpQueueSupported(ref.environmentId),
      queueWaiting: selectServerFollowUpQueueWaiting(useStore.getState(), ref),
      pendingAdds: followUps.countPendingFollowUpAdds(scopedThreadKey(ref)),
    });
  }

  // Exported for testing: the drain gate's per-thread snapshot.
  function readThreadDrainState(ref: ScopedThreadRef): ThreadOutboxDrainState {
    return {
      view: readQueueThreadView(useStore.getState(), ref),
      environment: readThreadOutboxEnvironment(ref.environmentId),
      ...(readServerFollowUpQueueWaiting(ref) ? { serverQueueWaiting: true } : {}),
    };
  }

  const outboxLimitWake = createOutboxLimitWake({
    run: () => runOutboxDrain(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });

  function runOutboxDrain(): void {
    void outbox
      .drainThreadOutbox({
        readThreadDrainState,
        sendQueuedMessage: sendQueuedThreadMessage,
        moveQueuedMessageToServer: followUps.moveQueuedThreadMessageToServer,
        onServerQueueMigrated: followUps.recordServerQueueMigrated,
      })
      .then(() => {
        const nowMs = Date.now();
        outboxLimitWake.sync(
          outbox.nextThreadOutboxLimitReleaseAtMs((ref) => readThreadDrainState(ref).view, nowMs),
          nowMs,
        );
      });
  }

  /** Loads the stored queue once and keeps delivering it until the returned stop. */
  function start(): () => void {
    let stopped = false;
    const run = () => {
      if (!stopped) runOutboxDrain();
    };
    // Drain once hydration lands: on a cold start a socket can open before the stored queue
    // exists, and a machine already connected would otherwise wait for an unrelated change.
    // A queue that could not be read then goes out once it can be.
    void outbox.hydrateThreadOutbox().then((readable) => {
      run();
      if (!readable) void outbox.whenStoredQueueRead().then(run);
    });
    const retention = createThreadOutboxDetailRetention({
      listMessages: outbox.listThreadOutboxMessages,
      isEnvironmentReady: (environmentId) =>
        readThreadOutboxEnvironment(environmentId).mutationReady,
      retain: retainThreadDetail,
    });
    retention.sync();
    const stops = [
      // The opened counter, not a global phase edge: with one machine connected the global phase
      // never leaves "connected" when a second one's socket opens.
      appAtomRegistry.subscribe(wsConnectionOpenedCountAtom, () => {
        outbox.retryStoredQueueRead();
        run();
      }),
      subscribeOutboxSettleDrain(run, 50, () => outbox.listThreadOutboxMessages().length > 0),
      // A machine that keeps follow-up queues takes the outbox's messages as soon as it says so.
      subscribeEnvironmentServerConfigs(run),
      // A Hub machine's session is ready only after its shell arrived.
      mobileHostedConnectionsStore.subscribe(() => {
        // This changes with every step of every machine's session.
        if (outbox.listThreadOutboxMessages().length > 0) run();
        retention.sync();
      }),
      // The failures each thread showed live baseline a message composed later on cached rows.
      outbox.trackThreadOutboxLiveCauses(),
      outbox.subscribeThreadOutbox(retention.sync),
      useStore.subscribe(retention.sync),
      appAtomRegistry.subscribe(wsConnectionOpenedCountAtom, retention.sync),
      appAtomRegistry.subscribe(wsConnectionStatusAtom, retention.sync),
    ];
    if (appAtomRegistry.get(wsConnectionOpenedCountAtom) > 0) run();
    return () => {
      stopped = true;
      outbox.stopStoredQueueRead();
      for (const stop of stops) stop();
      retention.dispose();
      outboxLimitWake.sync(null, 0);
    };
  }

  return {
    sendQueuedThreadMessage,
    readServerFollowUpQueueWaiting,
    readThreadOutboxEnvironment,
    readThreadDrainState,
    runOutboxDrain,
    start,
  };
}
