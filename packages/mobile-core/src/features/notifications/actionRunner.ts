import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import type { ScopedThreadRef } from "@ryco/contracts";

import { CommandFailure } from "../../bridge/implement.ts";
import { every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { ChatFacts } from "../composer/chatFacts.ts";
import type { ComposerBlockReason } from "../composer/model/composerGate.ts";
import { createThreadCommands } from "../thread/commands.ts";
import { buildThreadTimeline } from "../thread/model/threadTimelineModel.ts";
import { createThreadReader } from "../thread/reader.ts";
import { approvalIdOf } from "../thread/requests.ts";
import { requestKey, threadServices } from "../thread/services.ts";
import {
  decideNotificationThreadAction,
  NOTIFICATION_REPLY_GRACE_MS,
  type NotificationThreadActionStep,
  type PendingThreadAction,
} from "./model/notificationActions.ts";
import {
  clearPendingNotificationAction,
  clearPendingNotificationActions,
  readPendingNotificationAction,
} from "./model/pendingNotificationActions.ts";

/** How often a waiting action looks again, for its time limit. */
const RECHECK_MS = 1_000;

/** Reasons that keep every message out. The others are about the draft, which a reply is not. */
const CLOSED: ReadonlySet<ComposerBlockReason> = new Set([
  "missing",
  "loading",
  "read-only",
  "unavailable",
  "files-arriving",
  "reverting",
]);

const requestIdOf = ({ payload }: { readonly payload: unknown }): unknown =>
  typeof payload === "object" && payload !== null && "requestId" in payload
    ? payload.requestId
    : undefined;

/**
 * A chat this app already had open comes back before what its machine did meanwhile. So an
 * approval it has never heard of is not one that was answered, and a chat the list says is asking
 * something has not shown its question yet.
 */
function hasCaughtUp(
  { action, at }: PendingThreadAction,
  chat: {
    readonly requestIds: ReadonlyArray<unknown>;
    readonly asks: boolean;
    readonly question: unknown;
  },
): boolean {
  if (action.kind !== "reply") {
    return action.requestId === null || chat.requestIds.includes(action.requestId);
  }
  return (
    !chat.asks || chat.question !== undefined || Date.now() - at >= NOTIFICATION_REPLY_GRACE_MS
  );
}

type Step = Exclude<NotificationThreadActionStep, { readonly kind: "wait" }>;

/**
 * Carries out what a person tapped on a notification, once `decideNotificationThreadAction` says
 * it may: with the calls and the checks of the chat's own cards and composer, whether or not the
 * chat is on screen. What goes wrong is said in the chat.
 */
export function createActionRunner(core: PhoneCore) {
  const running = new Map<string, () => void>();

  function run(ref: ScopedThreadRef): void {
    const key = scopedThreadKey(ref);
    running.get(key)?.();
    const services = threadServices(core);
    const commands = createThreadCommands(services);
    const { composer } = core;
    const { sessions, outbox, drain, newMessageId, newCommandId } = composer.services;
    const reader = createThreadReader(services, ref);
    const chat = composer.chat(ref);
    const say = (error: string | null) => sessions.update(ref, { error });

    const decide = (
      pending: PendingThreadAction,
    ): { readonly step: NotificationThreadActionStep; readonly facts: ChatFacts } => {
      const view = reader.read();
      const facts = chat.read();
      const model = buildThreadTimeline(view.chrome)?.viewModel;
      const { activities = [] } = view.chrome ?? {};
      return {
        facts,
        step: decideNotificationThreadAction({
          pending,
          nowMs: Date.now(),
          threadLoaded:
            view.thread !== undefined &&
            view.liveDetailLoaded &&
            hasCaughtUp(pending, {
              requestIds: activities.map(requestIdOf),
              asks: view.summary?.hasPendingUserInput === true,
              question: model?.pendingUserInputs[0],
            }),
          ready: view.mutationReady && !view.promptsDisabled,
          pendingApprovals: model?.pendingApprovals ?? [],
          pendingUserInputs: model?.pendingUserInputs ?? [],
          composer: {
            disabled: facts.block !== null && CLOSED.has(facts.block.reason),
            editingQueuedMessage:
              facts.edit.active !== null || facts.session.savingQueueEdit !== null,
          },
        }),
      };
    };

    const answer = async (current: Extract<Step, { readonly kind: "answer" }>) => {
      const { requestId, userInputIdentity } = current.userInput;
      const card = requestKey(
        ref.environmentId,
        ref.threadId,
        "question",
        userInputIdentity?.requestEventId ?? requestId,
      );
      const { answers } = services.overlays;
      // Its card says so, and takes no second answer meanwhile.
      if ((answers.get(card)?.sending ?? null) !== null) return;
      answers.set(card, { sending: "Submitting…", error: null });
      try {
        await services.actions.respondToThreadUserInput({
          api: services.requireApi(ref.environmentId),
          threadId: ref.threadId,
          requestId,
          answers: { ...current.answers },
          userInputIdentity,
        });
      } finally {
        answers.set(card, undefined);
      }
    };

    /** A message of its own: it declines no approval, and leaves the draft and the queue alone. */
    const send = (text: string, { thread, selectedModel, tokenMode }: ChatFacts) => {
      if (thread === undefined || selectedModel === null) {
        say("The reply was not sent: no model is configured for this project.");
        return;
      }
      outbox.enqueueThreadOutboxMessage({
        ...ref,
        text,
        attachments: [],
        messageId: newMessageId(),
        commandId: newCommandId(),
        modelSelection: selectedModel,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        tokenMode,
        createdAt: new Date().toISOString(),
      });
      drain.runOutboxDrain();
    };

    const carryOut = async (current: Step, facts: ChatFacts): Promise<void> => {
      if (current.kind === "refuse") return say(current.message);
      // An earlier refusal no longer applies once this one is carried out.
      say(null);
      switch (current.kind) {
        case "respond":
          // A decision that did not arrive stands on its card, as one given there.
          await commands.answerApproval(
            {
              ...ref,
              requestId: approvalIdOf(current.approval),
              allow: current.decision === "accept",
            },
            { signal: new AbortController().signal },
          );
          return;
        case "answer":
          return await answer(current).catch(() =>
            say("The answer could not be delivered. Answer here."),
          );
        case "send":
          return send(current.text, facts);
      }
    };

    // The machine streams the chat for as long as this needs it.
    const release = reader.retain(false);
    let stop = () => {};
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      stop();
      release();
      if (running.get(key) === end) running.delete(key);
    };
    running.set(key, end);
    const look = () => {
      if (over) return;
      const pending = readPendingNotificationAction(ref, Date.now());
      // Another account's session, or a newer tap that runs on its own.
      if (pending === null) return end();
      const now = decide(pending);
      // Reading the chat can report a change of it, which looks again and may have acted.
      if (over || now.step.kind === "wait") return;
      clearPendingNotificationAction(ref, pending);
      stop();
      stop = () => {};
      running.delete(key);
      over = true;
      void carryOut(now.step, now.facts)
        .catch((error: unknown) =>
          say(
            error instanceof CommandFailure
              ? error.message
              : "The decision could not be delivered. Answer here.",
          ),
        )
        .finally(release);
    };
    stop = subscribeAll([reader.subscribe, chat.subscribe, every(RECHECK_MS)], look);
    look();
  }

  return {
    run,
    dropAll: () => {
      clearPendingNotificationActions();
      for (const end of [...running.values()]) end();
    },
  };
}
