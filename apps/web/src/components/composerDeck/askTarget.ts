// FILE: askTarget.ts
// Purpose: "Something else": from here on, what is typed in the composer answers this ask.
// Layer: Composer
// Exports: AskPlace, useAim

import { aimAnswer, useAnswerTarget, type AnswerTarget } from "./answerTarget";

/** Where an ask stands on the deck. */
export interface AskPlace {
  readonly askId: string;
  readonly threadKey: string;
  /** The one the reader sees; the others wait behind it, and take no keys. */
  readonly inView: boolean;
  readonly onFocusMessage: () => void;
}

export function useAim(place: AskPlace) {
  const target = useAnswerTarget(place.threadKey);
  return {
    aimed: target?.askId === place.askId,
    aim: (kind: AnswerTarget["kind"], question: string) => {
      aimAnswer(place.threadKey, { askId: place.askId, kind, question });
      place.onFocusMessage();
    },
  };
}
