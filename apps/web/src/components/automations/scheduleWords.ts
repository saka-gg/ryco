/** The automations surface's dates and times (`timeWords`) for the language showing now. */
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import type { AutomationsTranslator } from "@ryco/client-runtime/state/agentControl";
import {
  scheduleWords,
  type ScheduleWords,
} from "@ryco/client-runtime/state/automations/timeWords";
import { useMemo } from "react";

import { useTranslation } from "~/i18n";
import { useLocaleFormatters } from "~/i18n/formatters";

export { scheduleWords, type AutomationsTranslator, type ScheduleWords };

export function useScheduleWords(): ScheduleWords {
  const f = useLocaleFormatters();
  const t = useTranslation(automationsMessages);
  return useMemo(() => scheduleWords(f, t), [f, t]);
}
