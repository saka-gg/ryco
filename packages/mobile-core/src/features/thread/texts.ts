import { i18n } from "@ryco/client-runtime/i18n";
import { mobileThreadExtrasMessages } from "@ryco/client-runtime/i18n/messages/mobileThreadExtras";

import { derived } from "../../bridge/source.ts";
import { THREAD_WORDS } from "./words.ts";

const translate = derived((input: { readonly snapshot: ReturnType<typeof i18n.getSnapshot> }) =>
  i18n.translator(input.snapshot, mobileThreadExtrasMessages),
);

/** The texts of what opens from a chat, in the language of the moment; the same until it changes. */
export const threadTexts = {
  read: () => translate({ snapshot: i18n.getSnapshot() }),
  subscribe: i18n.subscribe,
};
export type ThreadTexts = ReturnType<typeof threadTexts.read>;

export const threadWords = (t: ThreadTexts) =>
  Object.fromEntries(THREAD_WORDS.map((word) => [word, t(`words.${word}`)])) as Record<
    (typeof THREAD_WORDS)[number],
    string
  >;
