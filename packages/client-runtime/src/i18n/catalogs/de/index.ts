/**
 * Every German namespace, as one lazily loaded bundle (`../loaders.ts`). Typed as
 * `LocaleMessages`, so a namespace or key German lacks fails typecheck.
 */
import type { LocaleMessages } from "../namespaces.ts";
import settings from "./settings.ts";
import settingsAppearance from "./settingsAppearance.ts";
import sidebar from "./sidebar.ts";

const messages: LocaleMessages = { settings, settingsAppearance, sidebar };

export default messages;
