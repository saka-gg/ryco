import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";
import { isManualTemporaryRule } from "@ryco/shared/temporaryThread";

import type { temporaryChatMessages } from "../../i18n/catalogs/en/temporaryChat.ts";
import type { Translator } from "../../i18n/runtime.ts";
import {
  type TemporarySpan,
  temporaryRuleSpan,
  temporarySpan,
  type TemporaryThreadStatus,
  temporaryTimeLeftMs,
} from "./temporaryThreads.ts";

export type TemporaryChatTranslator = Translator<typeof temporaryChatMessages.source>;

export const spanText = (t: TemporaryChatTranslator, { unit, count }: TemporarySpan): string =>
  t(`span.${unit}`, { count });

/** What deletes the chat, as a sentence: "Deleted after 1 hour without activity or when closed". */
export function ruleText(t: TemporaryChatTranslator, rule: TemporaryThreadRule): string {
  if (isManualTemporaryRule(rule)) return t("rule.manual");
  const parts = [
    ...(rule.afterMinutes === null
      ? []
      : [t("rule.after", { span: spanText(t, temporaryRuleSpan(rule.afterMinutes)) })]),
    ...(rule.onClose ? [t("rule.onClose")] : []),
    ...(rule.onSettle ? [t("rule.onSettle")] : []),
  ];
  return t("rule.deleted", {
    when: parts.reduce((first, second) => t("rule.or", { first, second })),
  });
}

/** When the chat goes, or what keeps it, as far as this app knows now. */
export function statusText(
  t: TemporaryChatTranslator,
  status: TemporaryThreadStatus,
  nowMs: number,
): string {
  switch (status.kind) {
    case "held":
      return t(status.hold === "working" ? "status.working" : "status.waiting");
    case "open":
      return ruleText(t, status.rule);
    case "due": {
      if (status.atMs <= nowMs) return t("status.now");
      const span = spanText(t, temporarySpan(temporaryTimeLeftMs(status, nowMs)));
      return t(status.closed ? "status.closed" : "status.due", { span });
    }
  }
}
