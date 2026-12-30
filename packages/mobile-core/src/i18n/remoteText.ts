/**
 * The words of the machine's screens (`mobileRemote`): devices, servers and the browser. The
 * models take a translator, English unless one is given: the Expo app shows these screens in
 * English, the native app in the reader's language.
 */
import { i18n, resolveLocaleSelection, type Translator } from "@ryco/client-runtime/i18n";
import { mobileRemoteMessages } from "@ryco/client-runtime/i18n/messages/mobileRemote";

export type RemoteText = Translator<typeof mobileRemoteMessages.source>;

export const englishRemoteText: RemoteText = i18n.translator(
  { selection: resolveLocaleSelection("en", []), bundle: null },
  mobileRemoteMessages,
);

/** The language that shows now; it changes with `i18n.subscribe`. */
export const remoteText = (): RemoteText =>
  i18n.translator(i18n.getSnapshot(), mobileRemoteMessages);
