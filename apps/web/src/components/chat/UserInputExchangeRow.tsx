import { memo } from "react";
import {
  USER_INPUT_EXCHANGE_COPY,
  userInputExchangeCancelledLabel,
  type UserInputExchangeTimelineEntry,
} from "@ryco/client-runtime/state/session";
import { type TimestampFormat } from "@ryco/contracts/settings";

import { formatTimestamp } from "../../timestampFormat";
import { QuestionPill, QuestionText } from "./QuestionBlock";
import { readExchangeAnswer } from "./userInputExchangeAnswer.logic";

/**
 * An agent's question once it is over (it waits in the composer), with what was chosen marked. An
 * answer in the reader's own words stands among the options as one more.
 */
export const UserInputExchangeRow = memo(function UserInputExchangeRow(props: {
  exchange: UserInputExchangeTimelineEntry;
  timestampFormat: TimestampFormat;
}) {
  const { exchange } = props;
  const timestamp = formatTimestamp(exchange.createdAt, props.timestampFormat);
  return (
    <div className="flex min-w-0 flex-col gap-4 px-1" data-user-input-exchange={exchange.id}>
      {exchange.questions.map((question) => {
        const { chosen, custom } = readExchangeAnswer(question);
        const unanswered = question.answer === null && !exchange.cancelled;
        return (
          <div key={question.id} role="group" aria-label={question.header || "Question"}>
            <QuestionText title={timestamp}>{question.question}</QuestionText>
            {question.options.length > 0 || custom !== null || unanswered ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {question.options.map((option) => (
                  <QuestionPill key={option} chosen={chosen.includes(option)}>
                    {option}
                    {chosen.includes(option) ? (
                      <span className="sr-only"> ({USER_INPUT_EXCHANGE_COPY.answerLabel})</span>
                    ) : null}
                  </QuestionPill>
                ))}
                {custom !== null ? (
                  <QuestionPill chosen>
                    <span className="whitespace-pre-wrap">{custom}</span>
                  </QuestionPill>
                ) : unanswered ? (
                  <span className="flex h-8 items-center text-[13px] text-muted-foreground">
                    {USER_INPUT_EXCHANGE_COPY.noAnswer}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      {exchange.cancelled ? (
        <p className="-mt-2 text-[13px] leading-5 text-muted-foreground" title={timestamp}>
          {userInputExchangeCancelledLabel(exchange)}
        </p>
      ) : null}
    </div>
  );
});
