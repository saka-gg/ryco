import { i18n, resolveLocaleSelection, type I18nSnapshot } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { mobileUsageMessages } from "@ryco/client-runtime/i18n/messages/mobileUsage";
import { statisticsMessages } from "@ryco/client-runtime/i18n/messages/statistics";

import { derived } from "../../bridge/source.ts";

const words = ({ snapshot }: { snapshot: I18nSnapshot }) => ({
  t: i18n.translator(snapshot, mobileUsageMessages),
  stats: i18n.translator(snapshot, statisticsMessages),
  format: localeFormatters(snapshot.selection),
});

export type UsageText = ReturnType<typeof words>;

// The Expo screens use the same presentation functions, with their original English defaults.
export const englishUsage = words({
  snapshot: { selection: resolveLocaleSelection("en", ["en-US"]), bundle: null },
});

const current = derived(words);
export const usageText = (): UsageText => current({ snapshot: i18n.getSnapshot() });
