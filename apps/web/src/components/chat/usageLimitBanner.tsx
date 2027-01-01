import {
  buildUsageLimitResumeDispatch,
  captureReviewedSendReadiness,
  commitSendTurnDispatch,
  type UsageLimitResumeThread,
} from "@ryco/client-runtime/state/composer";
import {
  deriveUsageLimitBanner,
  deriveUsageLimitHandoffTarget,
  usageLimitBannerDescription,
  usageLimitBannerNotice,
  usageLimitNoticePresentation,
  usageLimitProviderLabel,
  formatUsageLimitReset,
  type UsageLimitBannerModel,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ServerConfig, ThreadUsageLimit } from "@ryco/contracts";
import { GaugeIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { readEnvironmentConnection } from "../../environments/runtime";
import { isClaudeResumeReviewSkipped, useSettings } from "../../hooks/useSettings";
import { newCommandId } from "../../lib/utils";
import { Button } from "../ui/button";
import { claudeCacheReviewPresentation } from "./ClaudeCacheReview";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { errorMessage } from "~/lib/errorMessage";

/** setTimeout's largest delay; a later reset re-arms after the next render. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

export type UsageLimitBannerThread = Omit<UsageLimitResumeThread, "usageLimit"> & {
  readonly usageLimit?: ThreadUsageLimit | null | undefined;
  readonly snoozedUntil?: string | null | undefined;
};

type PendingAction = "resume" | "handoff" | "configure" | "snooze";

/** One run of an action; its identity tells runs apart across thread switches. */
interface PendingRun {
  readonly action: PendingAction;
}

export { usageLimitBannerDescription };

export interface UsageLimitAction {
  readonly id: string;
  readonly label: string;
  /** The label where the action says when the limit resets (the timeline). */
  readonly timelineLabel?: string;
  readonly primary: boolean;
  readonly title?: string;
  readonly run: () => void;
}

/** A thread stopped by its provider's usage limit, and what its reader can do about it. */
export interface UsageLimitPause {
  readonly limitId: string;
  /** Warnings are off: one line in the composer says it, and nothing is offered. */
  readonly quiet: boolean;
  readonly provider: string;
  readonly phase: UsageLimitBannerModel["phase"];
  readonly title: string;
  readonly description: string;
  readonly resetAt: string | null;
  /** The thread goes on by itself at the reset. */
  readonly resumesAtReset: boolean;
  readonly error: string | null;
  readonly busy: boolean;
  readonly actions: ReadonlyArray<UsageLimitAction>;
}

/** "15:40", with its day when that is not today. */
export function formatPauseReset(resetAt: string): string {
  const formatted = formatUsageLimitReset(resetAt);
  return new Date(resetAt).toDateString() === new Date().toDateString()
    ? (/\d{1,2}.\d{2}$/.exec(formatted)?.[0] ?? formatted)
    : formatted;
}

const readNowMs = () => Date.now();

/**
 * What a usage-limited thread offers: Resume now (through the shared send
 * engine, so the Claude cache review and readiness checks apply), Resume at reset /
 * Cancel auto-resume, and Snooze until reset. Null when the thread is not
 * limited. Only new servers project `usageLimit`, so this gates itself.
 */
export function useUsageLimitPause(input: {
  readonly thread: UsageLimitBannerThread | null;
  readonly environmentId: EnvironmentId | null;
  readonly serverConfig: ServerConfig | null;
  readonly dispatchAllowed: boolean;
  readonly snoozeEligibility: { readonly canSnooze: boolean };
}): UsageLimitPause | null {
  const { thread, environmentId, serverConfig, dispatchAllowed, snoozeEligibility } = input;
  const [nowMs, setNowMs] = useState(readNowMs);
  const [pendingRun, setPendingRun] = useState<PendingRun | null>(null);
  const [error, setError] = useState<{ readonly limitId: string; readonly message: string } | null>(
    null,
  );
  // ChatView keeps this hook across thread switches: a newly shown thread
  // starts from the current time with no action in flight.
  const threadKey = thread ? `${environmentId ?? ""}:${thread.id}` : null;
  const [stateThreadKey, setStateThreadKey] = useState(threadKey);
  if (stateThreadKey !== threadKey) {
    setStateThreadKey(threadKey);
    setNowMs(readNowMs);
    setPendingRun(null);
    setError(null);
  }
  const pending = pendingRun?.action ?? null;
  const warningsEnabled = useSettings((settings) => settings.usageLimitWarnings);

  const model = useMemo(() => {
    if (!thread) return null;
    return deriveUsageLimitBanner({
      thread,
      nodeAutoResume: serverConfig?.settings.autoResumeLimitedThreads ?? null,
      recoverySupported: serverConfig?.environment.capabilities.usageLimitRecovery === true,
      snoozeEligibility,
      snoozeSupported: serverConfig?.environment.capabilities.threadSnooze === true,
      dispatchAllowed: dispatchAllowed && environmentId !== null,
      handoffTarget: deriveUsageLimitHandoffTarget({ thread, serverConfig, nowMs }),
      nowMs,
    });
  }, [dispatchAllowed, environmentId, nowMs, serverConfig, snoozeEligibility, thread]);

  // Re-render at the reset: the copy and the offered actions change then.
  const refreshAtMs = model?.refreshAtMs ?? null;
  useEffect(() => {
    if (refreshAtMs === null) return;
    const timer = setTimeout(
      () => setNowMs(Date.now()),
      Math.min(Math.max(0, refreshAtMs - Date.now()), MAX_TIMER_DELAY_MS),
    );
    return () => clearTimeout(timer);
  }, [refreshAtMs]);

  if (!model || !thread || environmentId === null) return null;
  const limitId = model.limit.limitId;
  const presentation = usageLimitNoticePresentation(
    usageLimitBannerNotice(model.phase),
    warningsEnabled,
  );
  if (presentation === "hidden") return null;
  const pause = {
    limitId,
    quiet: presentation === "compact",
    provider: usageLimitProviderLabel(model.limit),
    phase: model.phase,
    title: model.title,
    description: usageLimitBannerDescription(model),
    resetAt: model.resetAt,
    resumesAtReset: model.description === "resuming-at-reset",
  };
  if (pause.quiet) return { ...pause, error: null, busy: false, actions: [] };

  const run = async (action: PendingAction, task: () => Promise<unknown>) => {
    const started: PendingRun = { action };
    setPendingRun(started);
    setError(null);
    try {
      await task();
    } catch (cause) {
      setError({
        limitId,
        message: errorMessage(cause, "The request failed."),
      });
    } finally {
      // An action still in flight from the thread shown before a switch must
      // not clear the pending state of one started since.
      setPendingRun((current) => (current === started ? null : current));
      setNowMs(Date.now());
    }
  };
  const requireApi = () => {
    const api = readEnvironmentApi(environmentId);
    if (!api) throw new Error("The owning machine is not connected.");
    return api;
  };
  const resumeNow = () =>
    run("resume", async () => {
      const dispatch = buildUsageLimitResumeDispatch({
        api: requireApi(),
        thread,
        claudeCacheReview: claudeCacheReviewPresentation,
        skipClaudeResumeReview: isClaudeResumeReviewSkipped,
        assertMutationReady: captureReviewedSendReadiness(environmentId, () =>
          readEnvironmentConnection(environmentId),
        ),
        createdAt: new Date().toISOString(),
        newCommandId,
      });
      if (dispatch) await commitSendTurnDispatch(dispatch);
    });
  const continueOnAccount = model.actions.continueOnAccount;
  const handOff = () =>
    run("handoff", async () => {
      if (!continueOnAccount) return;
      const dispatch = buildUsageLimitResumeDispatch({
        api: requireApi(),
        thread,
        handoffTo: continueOnAccount.selection,
        assertMutationReady: captureReviewedSendReadiness(environmentId, () =>
          readEnvironmentConnection(environmentId),
        ),
        createdAt: new Date().toISOString(),
        newCommandId,
      });
      if (dispatch) await commitSendTurnDispatch(dispatch);
    });
  const autoResume = model.actions.autoResume;
  const configure = (next: boolean) =>
    run("configure", () =>
      requireApi().orchestration.dispatchCommand({
        type: "thread.usage-limit.configure",
        commandId: newCommandId(),
        threadId: thread.id,
        limitId,
        autoResume: next,
        createdAt: new Date().toISOString(),
      }),
    );
  const resetAt = model.resetAt;
  const snooze = () =>
    run("snooze", () =>
      resetAt === null
        ? Promise.resolve()
        : requireApi().orchestration.dispatchCommand({
            type: "thread.snooze",
            commandId: newCommandId(),
            threadId: thread.id,
            snoozedUntil: resetAt,
          }),
    );

  const actions: UsageLimitAction[] = [];
  if (continueOnAccount) {
    actions.push({
      id: "handoff",
      label: pending === "handoff" ? "Switching…" : `Continue on ${continueOnAccount.label}`,
      primary: true,
      title: `Send "Continue where you left off." on ${continueOnAccount.label}, with this conversation as context`,
      run: () => void handOff(),
    });
  }
  if (model.actions.resumeNow) {
    actions.push({
      id: "resume",
      label: pending === "resume" ? "Resuming…" : "Resume now",
      // One primary action: continuing on another account, when offered.
      primary: !continueOnAccount,
      run: () => void resumeNow(),
    });
  }
  if (autoResume) {
    actions.push({
      id: "auto-resume",
      label: autoResume.scheduled ? "Cancel auto-resume" : "Resume at reset",
      ...(resetAt === null || autoResume.scheduled
        ? {}
        : { timelineLabel: `Wait until ${formatPauseReset(resetAt)}` }),
      primary: false,
      run: () => void configure(!autoResume.scheduled),
    });
  }
  if (model.actions.snoozeUntilReset) {
    actions.push({
      id: "snooze",
      label: "Snooze until reset",
      primary: false,
      run: () => void snooze(),
    });
  }
  return {
    ...pause,
    error: error?.limitId === limitId ? error.message : null,
    busy: pending !== null,
    actions,
  };
}

/** The pause as a composer banner, where the timeline does not show it. */
export function usageLimitBannerItem(pause: UsageLimitPause): ComposerBannerStackItem {
  return {
    id: `usage-limit:${pause.limitId}`,
    variant: "warning",
    icon: <GaugeIcon />,
    title: pause.title,
    description: (
      <>
        {pause.description}
        {pause.error ? (
          <span role="alert" className="mt-1 block text-destructive">
            {pause.error}
          </span>
        ) : null}
      </>
    ),
    actions:
      pause.actions.length > 0 ? (
        <>
          {pause.actions.map((action) => (
            <Button
              key={action.id}
              size="xs"
              variant={action.primary ? "default" : "outline"}
              disabled={pause.busy}
              onClick={action.run}
              title={action.title}
            >
              {action.label}
            </Button>
          ))}
        </>
      ) : undefined,
  };
}
