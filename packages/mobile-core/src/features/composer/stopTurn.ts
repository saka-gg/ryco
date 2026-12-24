import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  selectThreadByRef,
  selectWorkingDelegatedDescendants,
  useStore,
} from "@ryco/client-runtime/state/threads";
import type { ScopedThreadRef } from "@ryco/contracts";

import type { ChatFacts, ComposerServices } from "./chatFacts.ts";
import { readServerFollowUpQueueSupported } from "./delivery/followUpQueue.ts";
import { errorMessage } from "./errorMessage.ts";

/** Stops the running turn and holds what waits behind it, then asks about delegated tasks. */
export function createStop(services: ComposerServices, read: (ref: ScopedThreadRef) => ChatFacts) {
  const { sessions, outbox, apis, actions, questions } = services;

  /**
   * Stop means stop: this phone's queue is held before the turn can settle, and let go only if
   * the interrupt never reached the node. A node that keeps the queue holds it in the same step.
   */
  async function interrupt(ref: ScopedThreadRef, holdQueue: boolean): Promise<void> {
    const session = selectThreadByRef(useStore.getState(), ref)?.session;
    const held = outbox.holdThreadOutboxForInterrupt(
      scopedThreadKey(ref),
      session?.activeTurnId ?? null,
    );
    try {
      await actions.interruptThreadTurn(apis.ensure(ref.environmentId), ref.threadId, {
        holdQueue,
      });
    } catch (error) {
      held.undo();
      throw error;
    }
  }

  async function offerToStopDelegatedTasks(ref: ScopedThreadRef): Promise<void> {
    const working = selectWorkingDelegatedDescendants(useStore.getState(), ref);
    if (working.length === 0) return;
    const one = working.length === 1;
    const answer = await questions.ask({
      title: "Stopped",
      message: one
        ? "A task this chat delegated is still working."
        : `${working.length} tasks this chat delegated are still working.`,
      choices: [
        { id: "stop", label: one ? "Stop it too" : "Stop them too", role: "destructive" },
        { id: "keep", label: "Keep it running", role: "cancel" },
      ],
    });
    if (answer !== "stop") return;
    let failed = 0;
    for (const task of working) {
      await interrupt(task, false).catch(() => {
        failed += 1;
      });
    }
    if (failed > 0) {
      sessions.update(ref, {
        error: `${failed === 1 ? "A task" : `${failed} tasks`} could not be stopped. Open the task to stop it there.`,
      });
    }
  }

  return async function stop(ref: ScopedThreadRef): Promise<boolean> {
    const { canStop, stopping, turnId } = read(ref);
    if (!canStop || stopping) return false;
    const pendingStop = { turnId };
    sessions.update(ref, { pendingStop, error: null });
    try {
      await interrupt(ref, readServerFollowUpQueueSupported(ref.environmentId));
    } catch (error) {
      sessions.update(ref, (session) => ({
        error: `Could not stop. ${errorMessage(error)}`,
        ...(session.pendingStop === pendingStop ? { pendingStop: null } : {}),
      }));
      return false;
    }
    // Not awaited: the turn is stopped, whatever becomes of the question.
    void offerToStopDelegatedTasks(ref);
    return true;
  };
}
