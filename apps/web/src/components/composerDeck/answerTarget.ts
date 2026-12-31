// FILE: answerTarget.ts
// Purpose: Where the text in the composer goes when it answers something. Typed text is a message
//          unless the reader chose "Something else" on a question or an approval.
// Layer: Composer
// Exports: AnswerTarget, useAnswerTarget, readAnswerTarget, aimAnswer, useAnswerBy, giveAnswer

import { useEffect } from "react";
import { create } from "zustand";

export interface AnswerTarget {
  /** What on the composer asks. */
  readonly askId: string;
  /**
   * `text`: the draft is the answer. `approval`: the draft is what to do instead, so sending it
   * declines the approval and steers the turn.
   */
  readonly kind: "text" | "approval";
  readonly question: string;
}

const useAnswerTargetStore = create<{
  readonly byThread: Readonly<Record<string, AnswerTarget | undefined>>;
}>(() => ({ byThread: {} }));

export const useAnswerTarget = (threadKey: string | null): AnswerTarget | null =>
  useAnswerTargetStore((state) =>
    threadKey === null ? null : (state.byThread[threadKey] ?? null),
  );

export const readAnswerTarget = (threadKey: string | null): AnswerTarget | null =>
  threadKey === null ? null : (useAnswerTargetStore.getState().byThread[threadKey] ?? null);

export function aimAnswer(threadKey: string, target: AnswerTarget | null): void {
  useAnswerTargetStore.setState((state) => {
    const { [threadKey]: _previous, ...rest } = state.byThread;
    return { byThread: target === null ? rest : { ...rest, [threadKey]: target } };
  });
}

/** What each ask on screen does with an answer in the reader's own words; null: not right now. */
const takers = new Map<string, ((text: string) => void) | null>();

export function useAnswerBy(askId: string, onAnswer: ((text: string) => void) | null): void {
  useEffect(() => {
    takers.set(askId, onAnswer);
    return () => {
      if (takers.get(askId) === onAnswer) takers.delete(askId);
    };
  }, [askId, onAnswer]);
}

/**
 * Hands the text to what asked. `held`: it cannot take an answer right now, and says why itself.
 * `gone`: it is no longer there.
 */
export function giveAnswer(target: AnswerTarget, text: string): "taken" | "held" | "gone" {
  const take = takers.get(target.askId);
  if (take === undefined) return "gone";
  if (take === null) return "held";
  take(text);
  return "taken";
}
