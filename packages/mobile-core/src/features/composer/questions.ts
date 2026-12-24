import {
  STOP_BACKGROUND_WORK_CONFIRM_LABEL,
  STOP_BACKGROUND_WORK_TITLE,
  describeModelSwitchBlockedByBackgroundWork,
  type ClaudeCacheReviewPresentation,
  type CommitSendTurnDispatchInput,
} from "@ryco/client-runtime/state/composer";

import { CLAUDE_CACHE_REVIEW_TITLE, describeClaudeCacheReview } from "./model/claudeCacheReview.ts";

export interface QuestionChoice {
  readonly id: string;
  readonly label: string;
  readonly role: "default" | "cancel" | "destructive";
}

export interface Question {
  readonly id: string;
  readonly title: string;
  readonly message: string;
  readonly choices: ReadonlyArray<QuestionChoice>;
}

/**
 * What the core has to ask the person before it goes on (a send that would reload an expired
 * cache, tasks a Stop left running). The app shows the open questions wherever it is; an answer
 * no choice names, and a stopped core, count as the cancel choice.
 */
export function createQuestions(newId: () => string) {
  interface Open extends Question {
    readonly settle: (choice: string) => void;
  }
  let open: ReadonlyArray<Open> = [];
  const listeners = new Set<() => void>();
  const change = (next: ReadonlyArray<Open>) => {
    open = next;
    for (const listener of listeners) listener();
  };
  const cancelOf = (question: Question) =>
    question.choices.find((choice) => choice.role === "cancel")?.id ?? "";

  return {
    read: (): ReadonlyArray<Question> => open,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ask: (question: Omit<Question, "id">): Promise<string> =>
      new Promise((resolve) => {
        change([...open, { ...question, id: newId(), settle: resolve }]);
      }),
    /** False when the question was already answered. */
    answer: (id: string, choice: string | null): boolean => {
      const question = open.find((candidate) => candidate.id === id);
      if (question === undefined) return false;
      change(open.filter((candidate) => candidate !== question));
      const known = question.choices.some((candidate) => candidate.id === choice);
      question.settle(known && choice !== null ? choice : cancelOf(question));
      return true;
    },
    cancelAll: (): void => {
      const questions = open;
      change([]);
      for (const question of questions) question.settle(cancelOf(question));
    },
  };
}

export type Questions = ReturnType<typeof createQuestions>;

const CANCEL: QuestionChoice = { id: "cancel", label: "Cancel", role: "cancel" };

/** The Claude resume review, asked as a question. "Don't ask again" also turns it off. */
export function claudeCacheReviewQuestion(
  questions: Questions,
  stopAsking: () => void,
): ClaudeCacheReviewPresentation {
  return {
    review: async (review) => {
      const choice = await questions.ask({
        title: CLAUDE_CACHE_REVIEW_TITLE,
        message: describeClaudeCacheReview(review),
        choices: [
          { id: "continue", label: "Continue with full context", role: "default" },
          ...(review.compactUnavailableReason === null
            ? [{ id: "compact", label: "Compact then send", role: "default" } as const]
            : []),
          { id: "never-ask", label: "Don't ask again", role: "default" },
          CANCEL,
        ],
      });
      if (choice === "never-ask") {
        stopAsking();
        return "continue";
      }
      return choice === "continue" || choice === "compact" ? choice : "cancel";
    },
  };
}

/** "Stop tasks and switch", when background tasks hold back a model switch. */
export const stopBackgroundWorkQuestion =
  (questions: Questions): NonNullable<CommitSendTurnDispatchInput["confirmStopBackgroundWork"]> =>
  async (blocked) =>
    (await questions.ask({
      title: STOP_BACKGROUND_WORK_TITLE,
      message: describeModelSwitchBlockedByBackgroundWork(blocked),
      choices: [
        { id: "stop", label: STOP_BACKGROUND_WORK_CONFIRM_LABEL, role: "destructive" },
        CANCEL,
      ],
    })) === "stop";
