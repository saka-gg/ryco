import { i18n } from "@ryco/client-runtime/i18n";
import { mobileHomeMessages } from "@ryco/client-runtime/i18n/messages/mobileHome";

/** What the native app's Chats says, in the language that shows; another one after a change. */
export const homeTexts = {
  read: () => i18n.translator(i18n.getSnapshot(), mobileHomeMessages),
  subscribe: i18n.subscribe,
};
