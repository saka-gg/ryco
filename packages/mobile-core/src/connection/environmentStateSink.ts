import type {
  EnvironmentConnectionSupervisor,
  EnvironmentStateSink,
} from "@ryco/client-runtime/connection";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  isArchivedThreadStub,
  selectEnvironmentState,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { isEnvironmentShellLive } from "@ryco/client-runtime/state/threads/threadBodyResidency";
import type { EnvironmentId, ScopedProjectRef, ScopedThreadRef } from "@ryco/contracts";

// The supervisor methods the sink drives from live shell events. Threaded in as
// a getter (the supervisor is constructed after the sink), mirroring web's
// `supervisor: getEnvironmentSupervisor`.
type SinkSupervisor = Pick<
  EnvironmentConnectionSupervisor,
  | "disposeThreadDetailSubscription"
  | "evictIdleThreadDetailSubscriptionsToCapacity"
  | "reconcileThreadDetailSubscriptionEvictionForThread"
>;

/** What the connection driver wires into the sink it creates. */
export interface PhoneStateSinkDriverHooks {
  readonly supervisor: () => SinkSupervisor;
  readonly markProviderInvalidationNeeded: () => void;
  readonly flushProviderInvalidation: () => void;
}

/**
 * The app's own stores beside the threads store: composer drafts, terminal
 * state, diff caches, the saved snapshot. An app without one of them yet leaves
 * its hook out.
 */
export interface PhoneStateSinkAppHooks {
  /** A thread this phone did not list before arrived: a local draft may have become it. */
  readonly onThreadAppeared?: (threadRef: ScopedThreadRef) => void;
  /** A listed thread was archived. */
  readonly onThreadArchived?: (threadRef: ScopedThreadRef) => void;
  readonly onThreadRemoved?: (threadRef: ScopedThreadRef) => void;
  readonly reconcileSnapshotDerivedState?: () => void;
  readonly clearThreadDraft?: (threadRef: ScopedThreadRef) => void;
  readonly clearProjectDraftThread?: (projectRef: ScopedProjectRef) => void;
  readonly clearTerminalState?: (threadRef: ScopedThreadRef) => void;
  /**
   * Fired for every projection write this sink lands in the store, so a
   * persistence layer can capture the settled state debounced.
   */
  readonly onEnvironmentProjectionChanged?: (environmentId: EnvironmentId) => void;
}

interface ShellEventContext {
  /** The stored entry, an archived stub included: enough to tell a new thread and an archive flip. */
  readonly previousThread: { readonly archivedAt: string | null } | undefined;
  readonly threadRef: ScopedThreadRef | null;
}

const noop = () => undefined;

/**
 * The phone's presentation adapter for the connection supervisor: the analogue
 * of apps/web/src/environments/runtime/environmentStateSink.ts, minus the web
 * UI-store sync. The core apply/sync methods write shell snapshots and events
 * into `state/threads`; live thread events get the same promotion, cleanup and
 * detail-eviction treatment as the recovered-batch path in the driver.
 */
export function createPhoneEnvironmentStateSink(
  input: Partial<PhoneStateSinkDriverHooks> & PhoneStateSinkAppHooks = {},
): EnvironmentStateSink {
  const projectionChanged = input.onEnvironmentProjectionChanged ?? noop;
  return {
    // Snapshot each event's pre-apply thread so afterShellEventApplied can tell
    // a freshly promoted draft (no previous thread) from an existing one.
    applyShellEvents: (environmentId, events) => {
      const contexts = useStore
        .getState()
        .applyShellEvents(events, environmentId, (state, event): ShellEventContext => {
          const threadId =
            event.kind === "thread-upserted"
              ? event.thread.id
              : event.kind === "thread-removed"
                ? event.threadId
                : null;
          return {
            previousThread: threadId
              ? selectEnvironmentState(state, environmentId).threadShellById[threadId]
              : undefined,
            threadRef: threadId ? scopeThreadRef(environmentId, threadId) : null,
          };
        });
      projectionChanged(environmentId);
      return contexts;
    },
    afterShellEventApplied: (environmentId, event, context) => {
      const { previousThread, threadRef } = context as ShellEventContext;
      switch (event.kind) {
        case "thread-upserted": {
          if (!previousThread && threadRef) input.onThreadAppeared?.(threadRef);
          if (
            previousThread?.archivedAt === null &&
            event.thread.archivedAt !== null &&
            threadRef
          ) {
            input.onThreadArchived?.(threadRef);
          }
          input
            .supervisor?.()
            .reconcileThreadDetailSubscriptionEvictionForThread(environmentId, event.thread.id);
          input.supervisor?.().evictIdleThreadDetailSubscriptionsToCapacity();
          return;
        }
        case "thread-removed": {
          if (threadRef) {
            input.supervisor?.().disposeThreadDetailSubscription(environmentId, event.threadId);
            input.onThreadRemoved?.(threadRef);
          }
          return;
        }
        default:
          return;
      }
    },
    applyOrchestrationEvents: (environmentId, events) => {
      useStore.getState().applyOrchestrationEvents(events, environmentId);
      projectionChanged(environmentId);
    },
    syncServerShellSnapshot: (environmentId, snapshot) => {
      useStore.getState().syncServerShellSnapshot(snapshot, environmentId);
      projectionChanged(environmentId);
    },
    isArchivedThreadStub: (environmentId, threadId) =>
      isArchivedThreadStub(
        selectEnvironmentState(useStore.getState(), environmentId).threadShellById[threadId],
      ),
    applyLoadedThreadShells: (environmentId, threads) => {
      useStore.getState().applyLoadedThreadShells(threads, environmentId);
      projectionChanged(environmentId);
    },
    isEnvironmentShellLive: (environmentId) =>
      isEnvironmentShellLive(useStore.getState(), environmentId),
    reconcileSnapshotDerivedState: input.reconcileSnapshotDerivedState ?? noop,
    // No phone UI store.
    syncProjects: noop,
    syncThreads: noop,
    clearThreadDraft: input.clearThreadDraft ?? noop,
    clearProjectDraftThread: input.clearProjectDraftThread ?? noop,
    clearTerminalState: input.clearTerminalState ?? noop,
    // Wired by the driver to the app's file and diff caches; no-op standalone.
    markProviderInvalidationNeeded: input.markProviderInvalidationNeeded ?? noop,
    flushProviderInvalidation: input.flushProviderInvalidation ?? noop,
  };
}
