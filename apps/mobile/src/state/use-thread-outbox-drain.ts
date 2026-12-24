import {
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
} from "./environmentServerConfigs";
import { createMobileConnectionRegistry } from "../runtime/bootstrap";
import {
  readEnvironmentMutationReady,
  readEnvironmentShellLive,
} from "@ryco/mobile-core/connection/environmentMutationReady";
import { useEffect } from "react";

import {
  appAtomRegistry,
  wsConnectionOpenedCountAtom,
  wsConnectionStatusAtom,
} from "@ryco/client-runtime/rpc";
import { scopeThreadRef, scopedThreadKey } from "@ryco/client-runtime/scoped";
import type { ScopedThreadRef } from "@ryco/contracts";
import { DEFAULT_AGENT_TOKEN_MODE } from "@ryco/contracts/orchestration";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  commitSendTurnDispatch,
  composeOutgoingPrompt,
  captureReviewedSendReadiness,
} from "@ryco/client-runtime/state/composer";
import {
  followUpSendWaitsForServerQueue,
  readQueueThreadView,
  selectServerFollowUpQueueWaiting,
  type QueueEnvironmentReadiness,
  type QueueSendHooks,
} from "@ryco/client-runtime/state/message-queue";

import { ensureEnvironmentApi } from "../connection/environmentApi";
import { retainThreadDetailSubscription } from "../connection/threadDetail";
import { newCommandId } from "../lib/ids";
import {
  drainThreadOutbox,
  hydrateThreadOutbox,
  listThreadOutboxMessages,
  nextThreadOutboxLimitReleaseAtMs,
  subscribeThreadOutbox,
  trackThreadOutboxLiveCauses,
  type ThreadOutboxDrainState,
} from "./threadOutbox";
import {
  countPendingFollowUpAdds,
  moveQueuedThreadMessageToServer,
  readServerFollowUpQueueSupported,
  recordServerQueueMigrated,
} from "./followUpQueue";
import { isClaudeResumeReviewEnabled } from "./preferencesStore";
import { buildQueuedThreadMessageAttachments } from "./queuedThreadMessageAttachments";
import type { QueuedThreadMessage } from "./threadOutboxModel";
import { selectSubscribedClaudeReviewState, selectThreadByRef, useStore } from "./threadsRuntime";
import { useWsConnectionOpenedCount } from "../rpc/wsConnectionState";

// §3-14: dispatch a queued turn for an EXISTING thread through the runtime send
// path. The queued item carries its own composer settings (captured at enqueue);
// a message missing them cannot be sent and is dropped by the drain caller.
// Exported for testing.
export async function sendQueuedThreadMessage(
  message: QueuedThreadMessage,
  hooks: QueueSendHooks,
): Promise<void> {
  if (!message.modelSelection || !message.runtimeMode || !message.interactionMode) {
    throw new Error("Queued message is missing composer settings.");
  }
  const api = ensureEnvironmentApi(message.environmentId);
  const turnAttachments = await buildQueuedThreadMessageAttachments(message);
  const threadRef = scopeThreadRef(message.environmentId, message.threadId);
  await commitSendTurnDispatch({
    claudeCacheReview: {
      review: async (review) =>
        (await import("../features/threads/claudeCacheReview")).mobileClaudeCacheReview.review(
          review,
        ),
    },
    // Asked like the Claude resume review: a cancelled choice holds the message for an
    // explicit retry instead of dropping it (see the outbox's sendHead).
    confirmStopBackgroundWork: async (blocked) =>
      (await import("../features/threads/stopBackgroundWork")).mobileConfirmStopBackgroundWork(
        blocked,
      ),
    // The drain retains the queued thread's detail subscription, so the Claude
    // resume review can judge the subscribed state and skip the window read.
    readSubscribedClaudeReviewState: () =>
      selectSubscribedClaudeReviewState(useStore.getState(), threadRef),
    skipClaudeResumeReview: () => !isClaudeResumeReviewEnabled(),
    sourceProviderDriver: selectThreadByRef(useStore.getState(), threadRef)?.session?.provider,
    providerDriver:
      readEnvironmentServerConfig(message.environmentId)?.providers.find(
        (provider) => provider.instanceId === message.modelSelection?.instanceId,
      )?.driver ?? null,
    assertMutationReady: captureReviewedSendReadiness(message.environmentId, () =>
      createMobileConnectionRegistry().driver.supervisor.read(message.environmentId),
    ),
    api,
    threadId: message.threadId,
    isFirstMessage: false,
    isServerThread: true,
    title: "",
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
 * Whether the drain may trust this environment's rows and mutate it. The gate
 * consults the THREAD's environment: with several nodes connected, the global
 * status reflects whichever socket wrote last, and a queued message for an
 * offline node would be judged drainable because a different node happens to
 * be connected.
 */
export function readThreadOutboxEnvironment(
  environmentId: ScopedThreadRef["environmentId"],
): QueueEnvironmentReadiness {
  // Readiness is the shared reading (`environmentMutationReady.ts`): cached rows are not
  // evidence of what the node holds now.
  const shellLive = readEnvironmentShellLive(environmentId);
  return {
    shellLive,
    mutationReady: readEnvironmentMutationReady(environmentId),
    // A node that keeps follow-up queues itself takes the outbox's messages into its queue.
    ...(readServerFollowUpQueueSupported(environmentId) ? { serverQueue: true } : {}),
  };
}

/**
 * Whether a message for the thread must wait behind the node's follow-up queue: the node is
 * about to send its head (its dispatch leaves the session ready while it starts), or an add of
 * this device is still on its way. A turn start now would jump ahead of them.
 */
export function readServerFollowUpQueueWaiting(ref: ScopedThreadRef): boolean {
  return followUpSendWaitsForServerQueue({
    serverQueueSupported: readServerFollowUpQueueSupported(ref.environmentId),
    queueWaiting: selectServerFollowUpQueueWaiting(useStore.getState(), ref),
    pendingAdds: countPendingFollowUpAdds(scopedThreadKey(ref)),
  });
}

// Exported for testing: the drain gate's per-thread snapshot.
export function readThreadDrainState(ref: ScopedThreadRef): ThreadOutboxDrainState {
  return {
    view: readQueueThreadView(useStore.getState(), ref),
    environment: readThreadOutboxEnvironment(ref.environmentId),
    ...(readServerFollowUpQueueWaiting(ref) ? { serverQueueWaiting: true } : {}),
  };
}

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

const outboxLimitWake = createOutboxLimitWake({
  run: () => runOutboxDrain(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

export function runOutboxDrain(): void {
  void drainThreadOutbox({
    readThreadDrainState,
    sendQueuedMessage: sendQueuedThreadMessage,
    moveQueuedMessageToServer: moveQueuedThreadMessageToServer,
    onServerQueueMigrated: recordServerQueueMigrated,
  }).then(() => {
    const nowMs = Date.now();
    outboxLimitWake.sync(
      nextThreadOutboxLimitReleaseAtMs((ref) => readThreadDrainState(ref).view, nowMs),
      nowMs,
    );
  });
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
  debounceMs = 50,
  hasMessages: () => boolean = () => listThreadOutboxMessages().length > 0,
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

function useThreadOutboxDetailRetention(): void {
  useEffect(() => {
    const retention = createThreadOutboxDetailRetention({
      listMessages: listThreadOutboxMessages,
      isEnvironmentReady: (environmentId) =>
        readThreadOutboxEnvironment(environmentId).mutationReady,
      retain: (ref) => retainThreadDetailSubscription(ref.environmentId, ref.threadId),
    });
    retention.sync();
    const unsubscribers = [
      subscribeThreadOutbox(retention.sync),
      useStore.subscribe(retention.sync),
      appAtomRegistry.subscribe(wsConnectionOpenedCountAtom, retention.sync),
      appAtomRegistry.subscribe(wsConnectionStatusAtom, retention.sync),
    ];
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
      retention.dispose();
    };
  }, []);
}

/**
 * Mount point (RootStackLayout): hydrate the persisted outbox once, then drain it
 * whenever ANY environment's socket opens OR a thread settles — the offline outbox
 * drains on reconnect AND on turn-settle (spec §Bundling / §3-14). The trigger is
 * the opened counter, not a global phase edge: with one node already connected the
 * global phase never leaves "connected" when a second node's socket opens, and
 * that second node's queued messages would wait for an unrelated settle tick.
 * A bound wrapper; no import-time side effects.
 */
export function useThreadOutboxDrain(): void {
  const openedCount = useWsConnectionOpenedCount();

  useEffect(() => {
    // Drain once hydration lands: on a cold start the opened-count effect can
    // fire before the persisted queue exists, and an already-connected
    // environment would otherwise wait for an unrelated settle tick.
    void hydrateThreadOutbox().then(() => runOutboxDrain());
  }, []);

  useEffect(() => {
    if (openedCount === 0) return;
    runOutboxDrain();
  }, [openedCount]);

  // Settle-edge: drain when a thread's turn settles while queued messages wait.
  useEffect(() => subscribeOutboxSettleDrain(runOutboxDrain), []);

  // A node's config can land after its socket opened: one that keeps follow-up queues takes
  // the outbox's messages into its queue as soon as it says so.
  useEffect(() => subscribeEnvironmentServerConfigs(runOutboxDrain), []);

  // The failures each thread showed live baseline a message composed later
  // against cached rows.
  useEffect(() => trackThreadOutboxLiveCauses(), []);

  useThreadOutboxDetailRetention();
}
