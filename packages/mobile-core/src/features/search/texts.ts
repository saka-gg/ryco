import { i18n, sourceTranslator, type Translator } from "@ryco/client-runtime/i18n";
import { mobileSearchMessages } from "@ryco/client-runtime/i18n/messages/mobileSearch";

export type SearchText = Translator<typeof mobileSearchMessages.source>;

// The Expo screen still uses the English model. The native topic follows the app's selection.
export const englishSearchText: SearchText = sourceTranslator(mobileSearchMessages);
export const searchText = (): SearchText =>
  i18n.translator(i18n.getSnapshot(), mobileSearchMessages);
