import { i18n, sourceTranslator, type Translator } from "@ryco/client-runtime/i18n";
import { mobileHubMessages } from "@ryco/client-runtime/i18n/messages/mobileHub";

export type HubText = Translator<typeof mobileHubMessages.source>;

/** Expo keeps its English Hub screens. The native topics pass the current language on each read. */
export const englishHubText: HubText = sourceTranslator(mobileHubMessages);

export const hubText = (): HubText => i18n.translator(i18n.getSnapshot(), mobileHubMessages);
