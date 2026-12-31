import type { PendingUserInput } from "@ryco/client-runtime/state/session";
import {
  canDismissOptionalQuestion,
  dismissOptionalQuestions,
  optionalQuestionCardCopy,
  questionDraftKey,
  resolveOptionalAnswerRoute,
} from "@ryco/client-runtime/state/user-input";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { ChevronLeftIcon, ChevronRightIcon, MessageCircleQuestionMarkIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import {
  OptionalQuestionForm,
  releaseOptionalQuestionDraft,
  type OptionalQuestionDelivery,
} from "./OptionalQuestionForm";

/** One question generation: a provider may reuse a request id for a later question. */
const questionKey = (input: PendingUserInput) =>
  input.userInputIdentity?.requestEventId ?? input.requestId;

/**
 * The thread's open optional questions, in one panel over the composer. They outlive their
 * turns, so a long thread collects many: the panel takes one line however many wait, shows one
 * at a time when opened, newest first, and dismisses them one by one or together.
 */
export function OptionalQuestionPanel({
  environmentId,
  threadId,
  inputs,
  session,
  disabled,
  disabledReason = null,
  onRespond,
  onSendAsMessage,
  uploads = null,
}: OptionalQuestionDelivery & {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Oldest first, as the thread's activities derive them. */
  readonly inputs: ReadonlyArray<PendingUserInput>;
  /** The thread's session, for how an answer reaches the agent. */
  readonly session: Parameters<typeof resolveOptionalAnswerRoute>[0]["session"];
  readonly disabled: boolean;
  /** Why answering is unavailable right now, shown while the panel is disabled. */
  readonly disabledReason?: string | null;
}) {
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The question in view, held while the panel is open: a newer one never replaces it under the
  // user's hands, and once it is answered or dismissed its neighbour takes its place.
  const [shown, setShown] = useState<{ readonly key: string; readonly index: number } | null>(null);
  const questions = inputs.toReversed();
  const shownIndex = shown === null ? -1 : questions.findIndex((q) => questionKey(q) === shown.key);
  const index =
    shownIndex >= 0 ? shownIndex : Math.max(0, Math.min(shown?.index ?? 0, questions.length - 1));
  const current = questions[index];
  if (current === undefined) return null;
  const currentKey = questionKey(current);
  if (open && (shown?.key !== currentKey || shown.index !== index)) {
    setShown({ key: currentKey, index });
  }

  const count = questions.length;
  const route = resolveOptionalAnswerRoute({ userInput: current, session });
  const draftKeyOf = (input: PendingUserInput) =>
    questionDraftKey({
      environmentId,
      threadId,
      requestId: input.requestId,
      userInputIdentity: input.userInputIdentity,
    });
  const dismissable = (targets: ReadonlyArray<PendingUserInput>) =>
    !disabled && !dismissing && targets.some(canDismissOptionalQuestion);
  const dismiss = (targets: ReadonlyArray<PendingUserInput>) => {
    if (!dismissable(targets)) return;
    setDismissing(true);
    setError(null);
    void dismissOptionalQuestions(targets, (input) =>
      onRespond(input.requestId, {}, input.userInputIdentity),
    ).then(({ dismissed, refused }) => {
      for (const input of dismissed) releaseOptionalQuestionDraft(draftKeyOf(input), uploads);
      if (refused > 0) {
        setError(
          refused === 1
            ? "Could not dismiss the question. Check the connection and try again."
            : `Could not dismiss ${refused} questions. Check the connection and try again.`,
        );
      }
      setDismissing(false);
    });
  };
  const show = (next: number) => {
    const target = questions[next];
    if (target) setShown({ key: questionKey(target), index: next });
  };

  return (
    <section
      aria-label="Optional questions"
      data-testid="optional-question-panel"
      className="mx-auto mb-2 w-full max-w-(--chat-composer-max-width) overflow-hidden rounded-xl border border-border bg-background"
    >
      <div className="flex min-w-0 items-center gap-1 pr-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-xl py-2 pr-2 pl-3 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <MessageCircleQuestionMarkIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="shrink-0 text-[13px] font-medium">
            {count === 1 ? "Optional question" : `${count} optional questions`}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {open ? optionalQuestionCardCopy(route).status : current.questions[0]?.question}
          </span>
          <DisclosureChevron open={open} className="text-muted-foreground" />
        </button>
        {open && count > 1 ? (
          <div className="flex shrink-0 items-center" role="group" aria-label="Browse questions">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Previous question"
              disabled={index === 0}
              onClick={() => show(index - 1)}
            >
              <ChevronLeftIcon />
            </Button>
            <span aria-live="polite" className="px-1 text-xs text-muted-foreground tabular-nums">
              {index + 1} of {count}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Next question"
              disabled={index === count - 1}
              onClick={() => show(index + 1)}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        ) : null}
        <Button
          size="xs"
          variant="ghost"
          className="text-muted-foreground"
          title={disabled ? (disabledReason ?? undefined) : undefined}
          disabled={!dismissable(questions)}
          onClick={() => dismiss(questions)}
        >
          {count === 1 ? "Dismiss" : "Dismiss all"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="px-3 pb-2 text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div id={bodyId}>
        <DisclosureRegion open={open}>
          <OptionalQuestionForm
            key={currentKey}
            input={current}
            draftKey={draftKeyOf(current)}
            route={route}
            disabled={disabled || dismissing}
            disabledReason={disabled ? disabledReason : null}
            onRespond={onRespond}
            onSendAsMessage={onSendAsMessage}
            uploads={uploads}
            dismissAction={
              count > 1 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  disabled={!dismissable([current])}
                  onClick={() => dismiss([current])}
                >
                  Dismiss
                </Button>
              ) : null
            }
          />
        </DisclosureRegion>
      </div>
    </section>
  );
}
