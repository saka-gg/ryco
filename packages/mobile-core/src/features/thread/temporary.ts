import { i18n } from "@ryco/client-runtime/i18n";
import { mobileThreadExtrasMessages } from "@ryco/client-runtime/i18n/messages/mobileThreadExtras";
import { temporaryChatMessages } from "@ryco/client-runtime/i18n/messages/temporaryChat";
import {
  describeTemporaryThread,
  temporaryStatusTickMs,
  type SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import { statusText } from "@ryco/client-runtime/state/threads/temporaryThreadWords";

import type { WireBanner } from "./contract.ts";
import type { PendingBannerAction } from "./services.ts";

/** What a Keep on its way is about; a chat has one rule at a time. */
export const TEMPORARY_SUBJECT = "keep";
/** How long the machine may take to say that the chat is an ordinary one, once it took the Keep. */
export const KEEP_ECHO_WAIT_MS = 12_000;

export const temporaryTexts = () => i18n.translator(i18n.getSnapshot(), temporaryChatMessages);

/** What Keep says when the machine did not take it. */
export const keepFailure = () => {
  const t = temporaryTexts();
  return `${t("keep.failed")}. ${t("error")}`;
};

/**
 * When the machine deletes the chat, as far as this phone knows, and Keep. Its machine decides
 * alone (docs/temporary-chats.md), also while it is away from this phone: the banner then says
 * that, instead of a countdown nobody here can vouch for.
 */
export function temporaryBanner(input: {
  readonly summary: SidebarThreadSummary;
  /** The machine takes a change from this phone now. */
  readonly connected: boolean;
  /** Why not, where there is more to say than that it is away. */
  readonly refusal: string | null;
  /** What is here is a saved copy, or the last this phone heard. */
  readonly outdated: boolean;
  readonly pending: PendingBannerAction | null;
  readonly nowMs: number;
}): { readonly banner: WireBanner; readonly nextChangeAtMs: number | null } | null {
  const { summary, connected, refusal, outdated, pending, nowMs } = input;
  const status = describeTemporaryThread(summary, nowMs);
  if (status === null) return null;
  const t = temporaryTexts();
  const tExtras = i18n.translator(i18n.getSnapshot(), mobileThreadExtrasMessages);
  const isOver = status.kind === "due" && status.atMs <= nowMs;
  const text = () => {
    // It goes with the chat that started it, whatever its own rule leaves open.
    if (status.kind === "open" && summary.temporary?.parentThreadId !== undefined) {
      return t("status.children");
    }
    if (outdated && isOver) return tExtras("temporary.awayOver");
    if (outdated && status.kind === "held") return tExtras("temporary.awayHeld");
    return statusText(t, status, nowMs);
  };
  return {
    banner: {
      id: "temporary",
      kind: "temporary",
      tone: "info",
      placement: "top",
      title: t("title"),
      text: text(),
      hint: connected ? null : (refusal ?? tExtras("temporary.awayHint")),
      error: pending?.error ?? null,
      actions: [
        {
          id: "keep",
          label: t("keep.short"),
          primary: false,
          enabled: connected && (pending?.sending ?? null) === null,
        },
      ],
    },
    // Only a countdown changes by itself.
    nextChangeAtMs:
      status.kind === "due" && !isOver
        ? Math.min(status.atMs, nowMs + temporaryStatusTickMs(status, nowMs))
        : null,
  };
}
