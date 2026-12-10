/**
 * Every English namespace in one list, for the catalog check and tooling. App code imports the
 * one namespace it shows (`@ryco/client-runtime/i18n/messages/<id>`), never this list, so each
 * chunk carries only its own English.
 */
import { settingsMessages } from "./settings.ts";
import { settingsAppearanceMessages } from "./settingsAppearance.ts";
import { sidebarMessages } from "./sidebar.ts";

export const SOURCE_NAMESPACES = [
  settingsMessages,
  settingsAppearanceMessages,
  sidebarMessages,
] as const;
