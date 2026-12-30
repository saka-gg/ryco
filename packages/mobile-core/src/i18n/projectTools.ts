import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";

/** The words of a project's tools, for features whose own text is not translated yet. */
export const projectToolsText = () =>
  i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);
