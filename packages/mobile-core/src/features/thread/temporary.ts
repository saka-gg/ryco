import { i18n } from "@ryco/client-runtime/i18n";
import { temporaryChatMessages } from "@ryco/client-runtime/i18n/messages/temporaryChat";
import {
  describeTemporaryThread,
  temporarySpan,
  temporaryStatusTickMs,
  temporaryTimeLeftMs,
  type SidebarThreadSummary,
  type TemporaryThreadStatus,
} from "@ryco/client-runtime/state/threads";
import {
  spanText,
  statusText,
  type TemporaryChatTranslator,
} from "@ryco/client-runtime/state/threads/temporaryThreadWords";

import type { WireBanner } from "./contract.ts";
import type { PendingBannerAction } from "./services.ts";
import { threadTexts } from "./texts.ts";

/** What a Keep on its way is about; a chat has one rule at a time. */
export const TEMPORARY_SUBJECT = "keep";
/** What a machine waits after a lost connection before a chat counts as closed. */
const CLOSED_WITH_CONNECTION_MS = 10 * 60_000;
/** How long it may take to answer a Keep before the person can ask again. */
export const KEEP_ANSWER_WAIT_MS = 20_000;
/** How long the machine may take to say that the chat is an ordinary one, once it took the Keep. */
export const KEEP_ECHO_WAIT_MS = 12_000;

export const temporaryTexts = () => i18n.translator(i18n.getSnapshot(), temporaryChatMessages);

/** What Keep says when the machine did not take it. */
export const keepFailure = () => {
  const t = temporaryTexts();
  return `${t("keep.failed")}. ${t("error")}`;
};

/**
 * What was last heard of a chat whose machine is out of reach. Nothing here is a promise: another
 * device may have moved the time, and a chat that goes once it is closed goes ten minutes after
 * this phone's connection did.
 */
function lastHeard(
  t: TemporaryChatTranslator,
  status: TemporaryThreadStatus,
  goesWhenClosed: boolean,
  nowMs: number,
): string {
  const tExtras = threadTexts.read();
  if (status.kind === "held" && status.hold === "working") return tExtras("temporary.awayHeld");
  // Its time without this phone may still be up first.
  const isDueFirst =
    status.kind === "due" && (status.closed || status.atMs - nowMs <= CLOSED_WITH_CONNECTION_MS);
  if (goesWhenClosed && !isDueFirst) {
    return tExtras("temporary.awayClosed");
  }
  switch (status.kind) {
    case "held":
      return tExtras("temporary.awayWaiting");
    case "open":
      return statusText(t, status, nowMs);
    case "due":
      return status.atMs <= nowMs
        ? tExtras("temporary.awayOver")
        : tExtras("temporary.awayDue", {
            span: spanText(t, temporarySpan(temporaryTimeLeftMs(status, nowMs))),
          });
  }
}

/**
 * When the machine deletes the chat, as far as this phone knows, and Keep. Its machine decides
 * alone (docs/temporary-chats.md), also while it is away from this phone: the banner then says what
 * was last heard, instead of a countdown nobody here can vouch for.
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
  const isOver = status.kind === "due" && status.atMs <= nowMs;
  const text = () => {
    // It goes with the chat that started it, whatever its own rule leaves open.
    if (status.kind === "open" && summary.temporary?.parentThreadId !== undefined) {
      return t("status.children");
    }
    return outdated
      ? lastHeard(t, status, summary.temporary?.rule.onClose === true, nowMs)
      : statusText(t, status, nowMs);
  };
  return {
    banner: {
      id: "temporary",
      kind: "temporary",
      tone: "info",
      placement: "top",
      title: t("title"),
      text: text(),
      hint: connected ? null : (refusal ?? threadTexts.read()("temporary.awayHint")),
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
