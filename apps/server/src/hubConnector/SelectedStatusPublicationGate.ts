import {
  parseSelectedStatusNodeFrame,
  SELECTED_STATUS_RELAY_FEATURE,
  SELECTED_STATUS_RELAY_TYPE,
  type SelectedStatus,
  type SelectedStatusRelayFrame,
} from "@ryco/contracts/selected-status-relay";

export interface SelectedStatusLocalSelection {
  readonly grantId: string;
  readonly accountId: string;
  readonly projectId: string;
  readonly threadId: string;
}

interface Session {
  readonly advertisedByNode: readonly string[];
  readonly acknowledgedByHub: readonly string[];
}

export interface SelectedStatusVisibleSelectionAuthority {
  /**
   * True only when a current local owner grant has separately opted in to this exact account,
   * project and thread. The outer caller cannot derive this from a Hub request or thread shell.
   */
  readonly ownsVisibleSelection: (selection: SelectedStatusLocalSelection) => boolean;
  readonly readStatus: (
    selection: SelectedStatusLocalSelection,
    signal: AbortSignal,
  ) => Promise<SelectedStatus | null>;
}

const deadlineMs = 2_000;

/**
 * Unmounted staging seam. Bind this to a server-owned authenticated session object only,
 * never to a frame-supplied identity. The session lookup must return undefined while offline
 * and on a handshake that has not finished. Its exact object changes on every reconnect.
 */
export function createSelectedStatusPublicationGate(options: {
  readonly currentAuthenticatedSession: () => Session | undefined;
  readonly authority: SelectedStatusVisibleSelectionAuthority;
  /** Allocate the next durable per-grant revision. Returns null when that guarantee is lost. */
  readonly nextRevision: (selection: SelectedStatusLocalSelection) => number | null;
  /** Capture time after the narrow status lookup, never a caller-provided wall clock. */
  readonly now?: () => number;
  /** Synchronously queues to this exact session, refusing if it is no longer active. */
  readonly send: (session: Session, frame: SelectedStatusRelayFrame) => boolean;
}) {
  const { currentAuthenticatedSession, authority, nextRevision, now = Date.now, send } = options;
  return async (selection: SelectedStatusLocalSelection): Promise<boolean> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = performance.now() + deadlineMs;
    try {
      // Hold exact immutable coordinates across the yielding read without allowing caller drift.
      const pinned = Object.freeze({ ...selection });
      const session = currentAuthenticatedSession();
      if (session === undefined) return false;
      const context = {
        sender: "node",
        advertisedByNode: session.advertisedByNode,
        acknowledgedByHub: session.acknowledgedByHub,
      } as const;
      if (
        !context.advertisedByNode.includes(SELECTED_STATUS_RELAY_FEATURE) ||
        !context.acknowledgedByHub.includes(SELECTED_STATUS_RELAY_FEATURE) ||
        !authority.ownsVisibleSelection(pinned)
      )
        return false;

      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          resolve(null);
          controller.abort();
        }, deadlineMs);
      });
      const state = await Promise.race([timeout, authority.readStatus(pinned, controller.signal)]);
      if (
        state === null ||
        controller.signal.aborted ||
        performance.now() >= end ||
        currentAuthenticatedSession() !== session ||
        !authority.ownsVisibleSelection(pinned)
      )
        return false;

      const frame = parseSelectedStatusNodeFrame(
        {
          type: SELECTED_STATUS_RELAY_TYPE,
          publication: {
            type: "status",
            grantId: pinned.grantId,
            observation: {
              state,
              revision: nextRevision(pinned),
              observedAt: Math.floor(now() / 1000),
            },
          },
        },
        context,
      );
      return (
        frame !== null &&
        performance.now() < end &&
        currentAuthenticatedSession() === session &&
        authority.ownsVisibleSelection(pinned) &&
        send(session, frame)
      );
    } catch {
      return false;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    }
  };
}
