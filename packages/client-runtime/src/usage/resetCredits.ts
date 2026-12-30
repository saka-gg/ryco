import * as Schema from "effect/Schema";
import { CodexResetCreditInput as ResetInputSchema } from "@ryco/contracts/codex-reset-credits";
import { mobileUsageMessages, type UsageTranslator } from "../i18n/catalogs/en/mobileUsage.ts";
import { sourceTranslator } from "../i18n/runtime.ts";
import type { KVService } from "../platform/index.ts";
import type {
  CodexResetCreditAccount,
  CodexResetCreditInput,
  CodexResetCreditOutcome,
  ProviderInstanceId,
} from "@ryco/contracts";

const english: UsageTranslator = sourceTranslator(mobileUsageMessages);

export interface ResetCreditApi {
  readCodexResetCredits(input: {
    instanceId: ProviderInstanceId;
  }): Promise<CodexResetCreditAccount>;
  consumeCodexResetCredit(
    input: CodexResetCreditInput,
  ): Promise<{ outcome: CodexResetCreditOutcome }>;
  refreshProviders(input: { instanceId: ProviderInstanceId }): Promise<unknown>;
}
/** Keep the result independent of the language in which it was received. */
type ResetCreditNotice =
  | "reconnect"
  | "previous"
  | "loadFailed"
  | "changed"
  | "saveFailed"
  | "uncertain"
  | {
      readonly outcome: CodexResetCreditOutcome;
      readonly status: "refreshing" | "refreshed" | "refreshFailed";
    };

export function resetCreditNotice(notice: ResetCreditNotice, t: UsageTranslator = english): string {
  return typeof notice === "string"
    ? t(`reset.notice.${notice}`)
    : t(`reset.notice.${notice.status}`, { outcome: t(`reset.outcome.${notice.outcome}`) });
}

export interface ResetCreditState {
  readonly phase:
    | "idle"
    | "loading"
    | "ready"
    | "confirming"
    | "submitting"
    | "refreshing"
    | "uncertain"
    | "settled"
    | "error";
  readonly account?: CodexResetCreditAccount;
  readonly notice?: ResetCreditNotice | undefined;
  /** English compatibility for clients that do not yet render the notice in their language. */
  readonly message?: string | undefined;
  readonly attempt?: CodexResetCreditInput;
}
export const resetOutcomeMessage: Record<CodexResetCreditOutcome, string> = {
  reset: english("reset.outcome.reset"),
  alreadyRedeemed: english("reset.outcome.alreadyRedeemed"),
  noCredit: english("reset.outcome.noCredit"),
  nothingToReset: english("reset.outcome.nothingToReset"),
};

/** Platform-neutral state retained independently of UI lifetime/transport sessions.
 * No automatic consumption, no fresh key on an uncertain retry. Callers must pass
 * their current mutation-readiness decision for every operation.
 */
export function createResetCreditController(
  instanceId: ProviderInstanceId,
  newKey: () => string,
  persistence?: { kv: KVService; key: string },
) {
  let state: ResetCreditState = { phase: "idle" };
  const listeners = new Set<() => void>();
  let generation = 0;
  let busy = false;
  const publish = (next: Omit<ResetCreditState, "message">) => {
    state = { ...next, message: next.notice ? resetCreditNotice(next.notice) : undefined };
    for (const listener of listeners) listener();
  };
  let hydration: Promise<void> | undefined;
  const hydrate = () =>
    (hydration ??= (async () => {
      if (!persistence) return;
      const stored = await persistence.kv.getItem(persistence.key);
      if (stored === null) return;
      const saved = JSON.parse(stored);
      if (saved.scope !== persistence.key) throw new Error("Stored reset environment mismatch.");
      const attempt = Schema.decodeUnknownSync(ResetInputSchema)(saved.attempt);
      if (attempt.instanceId !== instanceId) throw new Error("Stored reset account mismatch.");
      publish({ ...state, attempt, phase: "uncertain" });
    })().catch((error: unknown) => {
      hydration = undefined;
      throw error;
    }));
  return {
    getSnapshot: () => state,
    canDispose: () =>
      listeners.size === 0 &&
      !busy &&
      !state.attempt &&
      state.phase !== "loading" &&
      state.phase !== "confirming",
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    disconnect() {
      generation++;
      if (busy) return; // In-flight consumption must settle or become uncertain.
      publish({
        ...state,
        phase: state.attempt ? "uncertain" : "idle",
        notice: "reconnect",
      });
    },
    async load(api: ResetCreditApi, allowed: () => boolean) {
      if (busy || !allowed()) return;
      const current = ++generation;
      publish({ ...state, phase: "loading" });
      try {
        await hydrate();
        if (current !== generation || !allowed()) return;
        const account = await api.readCodexResetCredits({ instanceId });
        if (current !== generation || !allowed()) return;
        publish({
          ...state,
          account,
          phase: state.attempt ? "uncertain" : "ready",
          ...(state.attempt
            ? {
                notice: "previous",
              }
            : { notice: undefined }),
        });
      } catch {
        if (current !== generation) return;
        publish({
          ...state,
          phase: state.attempt ? "uncertain" : "error",
          notice: "loadFailed",
        });
      }
    },
    requestConfirmation(allowed: boolean) {
      if (
        !allowed ||
        busy ||
        (state.phase !== "ready" && state.phase !== "settled") ||
        state.attempt ||
        !state.account?.accountBinding ||
        !(state.account.credits && state.account.credits.availableCount > 0)
      )
        return;
      publish({ ...state, phase: "confirming", notice: undefined });
    },
    cancel() {
      if (state.phase === "confirming") publish({ ...state, phase: "ready" });
    },
    async confirm(api: ResetCreditApi, allowed: () => boolean) {
      if (busy || !allowed() || (state.phase !== "confirming" && state.phase !== "uncertain"))
        return;
      const binding = state.attempt?.accountBinding ?? state.account?.accountBinding;
      if (!binding || (state.account?.accountBinding && state.account.accountBinding !== binding))
        return;
      const attempt = state.attempt ?? {
        instanceId,
        accountBinding: binding,
        idempotencyKey: newKey(),
      };
      generation++;
      busy = true;
      publish({ ...state, attempt, phase: "submitting", notice: undefined });
      try {
        if (persistence)
          await persistence.kv.setItem(
            persistence.key,
            JSON.stringify({ scope: persistence.key, attempt }),
          );
        const account = await api.readCodexResetCredits({ instanceId });
        if (!allowed() || account.accountBinding !== attempt.accountBinding) {
          publish({
            ...state,
            account,
            phase: "uncertain",
            notice: "changed",
          });
          return;
        }
        const result = await api.consumeCodexResetCredit(attempt);
        // Clear only after a definite protocol outcome, never after transport errors.
        try {
          if (persistence) await persistence.kv.removeItem(persistence.key);
          publish({
            account,
            phase: "refreshing",
            notice: { outcome: result.outcome, status: "refreshing" },
          });
        } catch {
          publish({
            account,
            attempt,
            phase: "uncertain",
            notice: "saveFailed",
          });
        }
        try {
          await api.refreshProviders({ instanceId });
          const refreshed = await api.readCodexResetCredits({ instanceId });
          publish({
            ...state,
            phase: state.attempt ? "uncertain" : "settled",
            ...(allowed() ? { account: refreshed } : {}),
            notice: state.attempt ? state.notice : { outcome: result.outcome, status: "refreshed" },
          });
        } catch {
          publish({
            ...state,
            phase: state.attempt ? "uncertain" : "settled",
            notice: { outcome: result.outcome, status: "refreshFailed" },
          });
        }
      } catch {
        publish({
          ...state,
          attempt,
          phase: "uncertain",
          notice: "uncertain",
        });
      } finally {
        busy = false;
      }
    },
  };
}
export type ResetCreditController = ReturnType<typeof createResetCreditController>;
const controllers = new Map<string, ResetCreditController>();
export function getResetCreditController(
  environmentId: string,
  instanceId: ProviderInstanceId,
  newKey: () => string,
  kv?: KVService,
): ResetCreditController {
  const key = JSON.stringify([environmentId, instanceId]);
  // Never evict an in-flight/uncertain attempt. Settled unmounted controllers
  // are cheap to recreate and should not accumulate as environments are removed.
  if (controllers.size >= 64) {
    for (const [entry, candidate] of controllers) {
      if (entry !== key && candidate.canDispose()) controllers.delete(entry);
      if (controllers.size < 64) break;
    }
  }
  let controller = controllers.get(key);
  if (!controller) {
    controller = createResetCreditController(
      instanceId,
      newKey,
      kv ? { kv, key: `ryco:codex-reset-attempt:${key}` } : undefined,
    );
    controllers.set(key, controller);
  }
  return controller;
}

export function resetCreditDetailLines(
  account: CodexResetCreditAccount,
  t: UsageTranslator = english,
  instant: (date: Date) => string = (date) => date.toLocaleString(),
): readonly string[] {
  const summary = account.credits;
  if (!summary) return [account.unavailableReason ?? t("reset.unavailable")];
  if (summary.credits === undefined) return [t("reset.unknown")];
  if (summary.credits.length === 0) return [t("reset.empty")];
  return summary.credits.map((credit) => {
    const expiry =
      credit.expiresAt === null
        ? t("reset.noExpiry")
        : credit.expiresAt === undefined
          ? t("reset.expiryUnknown")
          : t("reset.expires", { time: instant(new Date(credit.expiresAt * 1000)) });
    const detail = t("reset.detail", {
      title: credit.title || t("reset.earned"),
      status: t(`reset.status.${credit.status}`),
      time: instant(new Date(credit.grantedAt * 1000)),
      expiry,
    });
    return credit.description ? `${detail} · ${credit.description}` : detail;
  });
}
