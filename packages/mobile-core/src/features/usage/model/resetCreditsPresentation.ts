import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import {
  resetCreditDetailLines,
  resetCreditNotice,
  type ResetCreditApi,
  type ResetCreditState,
} from "@ryco/client-runtime/usage";
import { statisticsFormat } from "./statisticsFormat.ts";
import { englishUsage, type UsageText } from "../texts.ts";

/** What a button on a Codex account's banked resets does. */
export type ResetCreditAction = "request" | "confirm" | "cancel" | "load";

export interface ResetCreditsPresentation {
  readonly title: string;
  readonly notes: ReadonlyArray<string>;
  /** The question the buttons answer, while a reset waits to be confirmed. */
  readonly confirmation: string | null;
  readonly buttons: ReadonlyArray<{
    readonly action: ResetCreditAction;
    readonly label: string;
    readonly isEnabled: boolean;
  }>;
}

/** A Codex account's banked resets as they read, and what can be done with them now. */
export function describeResetCredits(
  state: ResetCreditState,
  allowed: boolean,
  text: UsageText = englishUsage,
): ResetCreditsPresentation {
  const { t } = text;
  const { account, attempt, phase } = state;
  const credits = account?.credits;
  const busy = phase === "loading" || phase === "submitting" || phase === "refreshing";
  const mismatched = attempt !== undefined && account?.accountBinding !== attempt.accountBinding;
  const notes = [
    allowed ? null : t("reset.permission"),
    phase === "refreshing" && !state.notice
      ? t("reset.refreshing")
      : phase === "submitting"
        ? t("reset.submitting")
        : phase === "loading"
          ? t("reset.loading")
          : null,
    ...(account ? resetCreditDetailLines(account, t, statisticsFormat(text).instant) : []),
    credits ? account?.unavailableReason : null,
    account?.accountLabel ? t("reset.account", { name: account.accountLabel }) : null,
    state.notice ? resetCreditNotice(state.notice, t) : state.message,
  ];
  const act: ResetCreditsPresentation["buttons"] =
    phase === "confirming"
      ? [
          { action: "confirm", label: t("reset.confirm"), isEnabled: allowed },
          { action: "cancel", label: t("reset.cancel"), isEnabled: true },
        ]
      : attempt
        ? [
            {
              action: "confirm",
              label: t("reset.retry"),
              isEnabled: allowed && !busy && !mismatched,
            },
          ]
        : [
            {
              action: "request",
              label: t("reset.use"),
              isEnabled:
                allowed &&
                !busy &&
                Boolean(account?.accountBinding) &&
                (credits?.availableCount ?? 0) > 0,
            },
          ];
  return {
    title: credits ? t("reset.count", { count: credits.availableCount }) : t("reset.title"),
    notes: notes.filter((note): note is string => Boolean(note)),
    confirmation:
      phase === "confirming"
        ? t("reset.question", { account: account?.accountLabel ?? t("reset.defaultAccount") })
        : null,
    buttons: [...act, { action: "load", label: t("reset.refresh"), isEnabled: allowed && !busy }],
  };
}

/** The reset calls over a device's connection of the moment. */
export function createResetCreditApi(
  readClient: () => Pick<WsRpcClient, "server"> | null,
  onRefresh?: () => void,
  text: () => UsageText = () => englishUsage,
): ResetCreditApi {
  const server = () => {
    const client = readClient();
    if (!client) throw new Error(text().t("error.disconnected"));
    return client.server;
  };
  return {
    readCodexResetCredits: (input) => server().readCodexResetCredits(input),
    consumeCodexResetCredit: (input) => server().consumeCodexResetCredit(input),
    refreshProviders: async (input) => {
      const result = await server().refreshProviders(input);
      onRefresh?.();
      return result;
    },
  };
}
