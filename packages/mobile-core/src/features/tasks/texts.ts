import { i18n } from "@ryco/client-runtime/i18n";
import { mobileTasksMessages } from "@ryco/client-runtime/i18n/messages/mobileTasks";

import { derived } from "../../bridge/source.ts";
import { TASKS_WORDS } from "./words.ts";

const translate = derived((input: { readonly snapshot: ReturnType<typeof i18n.getSnapshot> }) =>
  i18n.translator(input.snapshot, mobileTasksMessages),
);

/** The Tasks tab's texts in the language of the moment; the same one until that changes. */
export const taskTexts = {
  read: () => translate({ snapshot: i18n.getSnapshot() }),
  subscribe: i18n.subscribe,
};
export type TaskTexts = ReturnType<typeof taskTexts.read>;
type Word = (typeof TASKS_WORDS)[number];

export const taskWords = (t: TaskTexts) =>
  Object.fromEntries(TASKS_WORDS.map((word) => [word, t(`words.${word}`)])) as Record<Word, string>;
