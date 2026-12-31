// FILE: askTarget.ts
// Purpose: "Something else": from here on, what is typed in the composer answers this ask.
// Layer: Composer
// Exports: AskPlace, useAim

import { useEffect } from "react";

import { aimAnswer, useAnswerTarget, type AnswerTarget } from "./answerTarget";

/** Where an ask stands on the deck. */
export interface AskPlace {
  readonly askId: string;
  readonly threadKey: string;
  /** The one the reader sees; the others wait behind it, and take no keys. */
  readonly inView: boolean;
  readonly onFocusMessage: () => void;
}

/** `about`: what exactly is asked there now, as `AnswerTarget` has it. */
export function useAim(place: AskPlace, about: string) {
  const { askId, threadKey } = place;
  const target = useAnswerTarget(threadKey);
  const mine = target?.askId === askId;
  const outlived = mine && target.about !== about;
  useEffect(() => {
    if (outlived) aimAnswer(threadKey, null);
  }, [outlived, threadKey]);
  return {
    aimed: mine && !outlived,
    aim: (kind: AnswerTarget["kind"], question: string) => {
      aimAnswer(threadKey, { askId, about, kind, question });
      place.onFocusMessage();
    },
  };
}
