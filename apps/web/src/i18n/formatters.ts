/**
 * Locale-aware dates, numbers, relative times and lists for React. Apart from `./index.ts`
 * because the formatters are a module of their own (`@ryco/client-runtime/i18n/format`) that
 * only surfaces formatting dates load; the shell and boot translate without them.
 */
import { useSyncExternalStore } from "react";
import { type LocaleFormatters, localeFormatters } from "@ryco/client-runtime/i18n/format";

import { addClientSettingsListener, getClientSettingsSnapshot } from "../hooks/clientSettingsStore";
import { useI18nSnapshot } from "./index";

const readTimestampFormat = () => getClientSettingsSnapshot().timestampFormat;

/** Formatters for the language showing and the Time format setting. */
export function useLocaleFormatters(): LocaleFormatters {
  const { selection } = useI18nSnapshot();
  const timestampFormat = useSyncExternalStore(
    addClientSettingsListener,
    readTimestampFormat,
    readTimestampFormat,
  );
  return localeFormatters(selection, timestampFormat);
}

/**
 * The instant format previews show (Settings → Time format, Language): fixed, so a preview never
 * reads the clock during render, and the 14th, so day and month cannot be confused.
 */
export const FORMAT_PREVIEW_DATE = new Date(2026, 2, 14, 15, 45);

export type { LocaleFormatters } from "@ryco/client-runtime/i18n/format";
