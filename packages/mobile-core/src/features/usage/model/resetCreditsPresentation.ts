import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import {
  resetCreditDetailLines,
  type ResetCreditApi,
  type ResetCreditState,
} from "@ryco/client-runtime/usage";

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
): ResetCreditsPresentation {
  const { account, attempt, phase } = state;
  const credits = account?.credits;
  const busy = phase === "loading" || phase === "submitting" || phase === "refreshing";
  const mismatched = attempt !== undefined && account?.accountBinding !== attempt.accountBinding;
  const notes = [
    allowed ? null : "Reconnect with account-change permission to use reset credits.",
    phase === "refreshing"
      ? "Refreshing account limits…"
      : phase === "submitting"
        ? "Checking account and redeeming…"
        : phase === "loading"
          ? "Loading reset credits…"
          : null,
    ...(account ? resetCreditDetailLines(account) : []),
    credits ? account?.unavailableReason : null,
    account?.accountLabel ? `Account: ${account.accountLabel}` : null,
    state.message,
  ];
  const act: ResetCreditsPresentation["buttons"] =
    phase === "confirming"
      ? [
          { action: "confirm", label: "Confirm redemption", isEnabled: allowed },
          { action: "cancel", label: "Cancel", isEnabled: true },
        ]
      : attempt
        ? [
            {
              action: "confirm",
              label: "Retry same reset attempt",
              isEnabled: allowed && !busy && !mismatched,
            },
          ]
        : [
            {
              action: "request",
              label: "Use one reset…",
              isEnabled:
                allowed &&
                !busy &&
                Boolean(account?.accountBinding) &&
                (credits?.availableCount ?? 0) > 0,
            },
          ];
  return {
    title: `Banked resets${credits ? ` · ${credits.availableCount}` : ""}`,
    notes: notes.filter((note): note is string => Boolean(note)),
    confirmation:
      phase === "confirming"
        ? `Use one banked reset for ${account?.accountLabel ?? "this Codex account"}? A credit is spent only if Codex accepts the reset. This cannot be undone.`
        : null,
    buttons: [...act, { action: "load", label: "Refresh resets", isEnabled: allowed && !busy }],
  };
}

/** The reset calls over a device's connection of the moment. */
export function createResetCreditApi(
  readClient: () => Pick<WsRpcClient, "server"> | null,
  onRefresh?: () => void,
): ResetCreditApi {
  const server = () => {
    const client = readClient();
    if (!client) throw new Error("Device disconnected.");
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
