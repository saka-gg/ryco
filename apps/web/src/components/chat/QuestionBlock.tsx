// FILE: QuestionBlock.tsx
// Purpose: An agent's question in the timeline: its words over the options as pills. The same
//          block shows it waiting and, later, answered, so answering changes only the pills.
// Layer: Chat timeline
// Exports: PendingQuestionRow, QuestionText, QuestionPill

import { isHttpLink } from "@ryco/shared/userInputExchange";
import { CheckIcon, ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";

import { openExternalLink } from "../../lib/openExternalLink";
import { cn } from "~/lib/utils";
import { usePendingQuestion, type PendingQuestionControls } from "./usePendingQuestion";

export function QuestionText(props: {
  readonly children: string;
  /** Which of several questions this is. */
  readonly position?: { readonly index: number; readonly count: number } | undefined;
  readonly title?: string;
}) {
  const { position } = props;
  return (
    <p
      className="max-w-[72ch] whitespace-pre-wrap wrap-anywhere text-[0.90625rem] leading-[1.62] text-foreground/88 phone:text-sm phone:leading-relaxed"
      title={props.title}
    >
      {props.children}
      {position && position.count > 1 ? (
        <span className="ml-2 text-xs text-muted-foreground tabular-nums">
          {position.index + 1} of {position.count}
        </span>
      ) : null}
    </p>
  );
}

const PILL_CLASS_NAME =
  "inline-flex min-h-8 max-w-full shrink-0 items-center gap-[7px] rounded-2xl px-[13px] py-1 text-left text-[13px] leading-[18px] text-foreground/88 phone:text-foreground ring-1 ring-inset ring-foreground/18 [transition:background-color_.2s,opacity_.25s,color_.2s]";

export function QuestionPill(props: {
  readonly children: ReactNode;
  readonly chosen: boolean;
  /** Pressed to choose it; without it the pill only tells what was offered. */
  readonly onSelect?: (() => void) | undefined;
  readonly disabled?: boolean;
  /** Several can be chosen, so one says whether it is. */
  readonly multiple?: boolean;
  readonly shortcut?: number | undefined;
}) {
  const { chosen, onSelect } = props;
  const className = cn(
    PILL_CLASS_NAME,
    chosen ? "bg-foreground/9 ring-transparent" : (props.disabled || !onSelect) && "opacity-40",
  );
  const content = (
    <>
      {chosen ? <CheckIcon aria-hidden className="size-3 shrink-0" /> : null}
      <span className="min-w-0 wrap-anywhere">{props.children}</span>
    </>
  );
  if (!onSelect) {
    return (
      <span className={className} data-question-option={chosen ? "chosen" : "passed"}>
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={onSelect}
      aria-pressed={props.multiple || chosen ? chosen : undefined}
      aria-keyshortcuts={props.shortcut === undefined ? undefined : String(props.shortcut)}
      title={props.shortcut === undefined ? undefined : `Press ${props.shortcut}`}
      data-question-option={chosen ? "chosen" : "open"}
      className={cn(
        className,
        "outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
        !props.disabled && !chosen && "hover:bg-foreground/7",
      )}
    >
      {content}
    </button>
  );
}

/** The question the turn waits on. A custom answer is typed in the composer. */
export function PendingQuestionRow(props: PendingQuestionControls) {
  const { prompt, isResponding, questionIndex } = props;
  const { progress, activeQuestion, selectOption } = usePendingQuestion(props);
  if (!activeQuestion) return null;
  const link =
    activeQuestion.link !== undefined && isHttpLink(activeQuestion.link)
      ? activeQuestion.link
      : null;
  const describes = activeQuestion.options.some(
    (option) => option.description && option.description !== option.label,
  );
  return (
    <div
      // The next question of the same request takes this one's place, and is seen to.
      key={activeQuestion.id}
      className="timeline-send px-1 pb-[18px]"
      role="group"
      aria-label={activeQuestion.header || "Question"}
      data-pending-question={prompt.requestId}
    >
      <QuestionText position={{ index: questionIndex, count: prompt.questions.length }}>
        {activeQuestion.question}
      </QuestionText>
      {prompt.responseState === "uncertain" ? (
        <p role="status" className="mt-1 text-[13px] leading-5 text-muted-foreground">
          Answer delivery is unconfirmed. Await provider confirmation or restart the turn; resending
          could duplicate it.
        </p>
      ) : activeQuestion.multiSelect ? (
        <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
          Select one or more options.
        </p>
      ) : null}
      <div className={cn("mt-2 flex gap-1.5", describes ? "flex-col" : "flex-wrap")}>
        {activeQuestion.options.map((option, index) => (
          <div key={option.label} className="flex min-w-0 max-w-full items-center gap-2.5">
            <QuestionPill
              chosen={progress.selectedOptionLabels.includes(option.label)}
              disabled={isResponding}
              multiple={activeQuestion.multiSelect === true}
              shortcut={index < 9 ? index + 1 : undefined}
              onSelect={() => selectOption(activeQuestion, option.label)}
            >
              {option.label}
            </QuestionPill>
            {option.description && option.description !== option.label ? (
              <span className="min-w-0 text-[13px] leading-5 text-muted-foreground">
                {option.description}
              </span>
            ) : null}
          </div>
        ))}
        {link ? (
          // Opens only on a press: in the default browser on desktop, a new tab on the web.
          <button
            type="button"
            className="inline-flex h-8 w-fit items-center gap-[7px] rounded-full px-[13px] text-[13px] text-muted-foreground outline-none hover:bg-foreground/7 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
            onClick={() => openExternalLink(link, "Unable to open link")}
          >
            <ExternalLinkIcon aria-hidden className="size-3" />
            Open link
          </button>
        ) : null}
      </div>
    </div>
  );
}
