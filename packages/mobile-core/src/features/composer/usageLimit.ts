import {
  buildUsageLimitResumeDispatch,
  captureReviewedSendReadiness,
  commitSendTurnDispatch,
} from "@ryco/client-runtime/state/composer";
import { findThreadWorktree } from "@ryco/client-runtime/state/files";
import {
  deriveThreadSnoozeEligibility,
  deriveUsageLimitBanner,
  deriveUsageLimitHandoffTarget,
  isArchivedThreadStub,
  selectSidebarThreadSummaryByRef,
  selectSidebarWorktreesAcrossEnvironments,
  usageLimitBannerDescription,
  usageLimitBannerNotice,
  usageLimitNoticePresentation,
  useStore,
} from "@ryco/client-runtime/state/threads";
import type { ScopedThreadRef } from "@ryco/contracts";

import type { ChatFacts, ComposerServices } from "./chatFacts.ts";
import { errorMessage } from "./errorMessage.ts";
import type { UsageLimitAction } from "./sessions.ts";

function canSnooze(chat: ChatFacts, nowMs: number): boolean {
  const { ref, thread, machine } = chat;
  const state = useStore.getState();
  const summary = selectSidebarThreadSummaryByRef(state, ref);
  if (!thread || !summary || isArchivedThreadStub(summary) || !machine) return false;
  return deriveThreadSnoozeEligibility({
    thread: summary,
    worktree: findThreadWorktree(thread, selectSidebarWorktreesAcrossEnvironments(state)),
    environment: { threadSettlementSupported: machine.threadSettlementSupported ?? "unknown" },
    hasLocalQueuedMessage: chat.outboxMessages.length > 0,
    deliveryUnknown: machine.deliveryUnknown,
    nowMs,
  }).canSnooze;
}

function bannerOf(chat: ChatFacts, nowMs: number) {
  const { thread, config, capabilities } = chat;
  if (!thread || chat.unstarted) return null;
  return deriveUsageLimitBanner({
    thread,
    nodeAutoResume: config?.settings.autoResumeLimitedThreads ?? null,
    recoverySupported: capabilities?.usageLimitRecovery === true,
    snoozeEligibility: { canSnooze: canSnooze(chat, nowMs) },
    snoozeSupported: capabilities?.threadSnooze === true,
    dispatchAllowed:
      chat.connected &&
      chat.mutationReady &&
      !chat.actionsDisabled &&
      chat.block?.reason !== "files-arriving",
    handoffTarget: deriveUsageLimitHandoffTarget({ thread, serverConfig: config, nowMs }),
    nowMs,
  });
}

/** The banner of a chat its account's usage limit stopped, or null. */
export function usageLimitOf(chat: ChatFacts, warningsEnabled: boolean) {
  const model = bannerOf(chat, Date.now());
  if (!model) return null;
  const presentation = usageLimitNoticePresentation(
    usageLimitBannerNotice(model.phase),
    warningsEnabled,
  );
  if (presentation === "hidden") return null;
  const { usageLimitAction: pending, usageLimitError: error } = chat.session;
  const { resumeNow, continueOnAccount, autoResume, snoozeUntilReset } = model.actions;
  const offered: ReadonlyArray<{ readonly id: UsageLimitAction; readonly label: string } | null> = [
    continueOnAccount && {
      id: "handoff",
      label: pending === "handoff" ? "Switching…" : `Continue on ${continueOnAccount.label}`,
    },
    resumeNow ? { id: "resume", label: pending === "resume" ? "Resuming…" : "Resume now" } : null,
    autoResume && {
      id: "configure",
      label: autoResume.scheduled ? "Cancel auto-resume" : "Resume at reset",
    },
    snoozeUntilReset ? { id: "snooze", label: "Snooze until reset" } : null,
  ];
  return {
    title: model.title,
    detail: usageLimitBannerDescription(model),
    // An error speaks for the limit it was raised under, not a newer one.
    error: error?.limitId === model.limit.limitId ? error.message : null,
    busy: pending !== null,
    /** Warnings turned off: why the chat stopped, without the actions. */
    actions: presentation === "compact" ? [] : offered.filter((action) => action !== null),
  };
}

export function createUsageLimitActions(
  services: ComposerServices,
  read: (ref: ScopedThreadRef) => ChatFacts,
) {
  const { sessions, apis, newCommandId } = services;

  return async function run(ref: ScopedThreadRef, action: UsageLimitAction): Promise<boolean> {
    const chat = read(ref);
    const { thread, session } = chat;
    const model = bannerOf(chat, Date.now());
    if (!thread || !model || session.usageLimitAction !== null) return false;
    const { limit, resetAt, actions } = model;
    const { environmentId, threadId } = ref;
    const createdAt = new Date().toISOString();

    const resume = async (
      handoffTo?: Parameters<typeof buildUsageLimitResumeDispatch>[0]["handoffTo"],
    ) => {
      const dispatch = buildUsageLimitResumeDispatch({
        api: apis.ensure(environmentId),
        thread,
        handoffTo,
        claudeCacheReview: services.claudeCacheReview,
        skipClaudeResumeReview: () => !services.isClaudeResumeReviewEnabled(),
        assertMutationReady: captureReviewedSendReadiness(environmentId, () =>
          apis.readConnection(environmentId),
        ),
        createdAt,
        newCommandId,
      });
      if (dispatch) await commitSendTurnDispatch(dispatch);
    };
    const work = (): Promise<unknown> | null => {
      switch (action) {
        case "resume":
          return actions.resumeNow ? resume() : null;
        case "handoff":
          return actions.continueOnAccount ? resume(actions.continueOnAccount.selection) : null;
        case "configure":
          return (
            actions.autoResume &&
            apis.ensure(environmentId).orchestration.dispatchCommand({
              type: "thread.usage-limit.configure",
              commandId: newCommandId(),
              threadId,
              limitId: limit.limitId,
              autoResume: !actions.autoResume.scheduled,
              createdAt,
            })
          );
        case "snooze":
          return actions.snoozeUntilReset && resetAt !== null
            ? apis.ensure(environmentId).orchestration.dispatchCommand({
                type: "thread.snooze",
                commandId: newCommandId(),
                threadId,
                snoozedUntil: resetAt,
              })
            : null;
      }
    };

    sessions.update(ref, { usageLimitAction: action, usageLimitError: null });
    try {
      return (await work()) !== null;
    } catch (error) {
      sessions.update(ref, {
        usageLimitError: { limitId: limit.limitId, message: errorMessage(error) },
      });
      return false;
    } finally {
      sessions.update(ref, { usageLimitAction: null });
    }
  };
}
