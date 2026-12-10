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

const readNowMs = () => Date.now();

/**
 * The composer banner for a usage-limited thread: Resume now (through the shared send
 * engine, so the Claude cache review and readiness checks apply), Resume at reset /
 * Cancel auto-resume, and Snooze until reset. Returns null when the thread is not
 * limited. Only new servers project `usageLimit`, so the banner gates itself.
 */
export function useUsageLimitBannerItem(input: {
  readonly thread: UsageLimitBannerThread | null;
  readonly environmentId: EnvironmentId | null;
  readonly serverConfig: ServerConfig | null;
  readonly dispatchAllowed: boolean;
  readonly snoozeEligibility: { readonly canSnooze: boolean };
}): ComposerBannerStackItem | null {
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
  if (presentation === "compact") {
    // Warnings are off: say why the thread stopped and when it can go on, nothing more.
    return {
      id: `usage-limit:${limitId}`,
      variant: "warning",
      icon: <GaugeIcon />,
      title: model.title,
      description: usageLimitBannerDescription(model),
    };
  }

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

  const visibleError = error?.limitId === limitId ? error.message : null;
  return {
    id: `usage-limit:${limitId}`,
    variant: "warning",
    icon: <GaugeIcon />,
    title: model.title,
    description: (
      <>
        {usageLimitBannerDescription(model)}
        {visibleError ? (
          <span role="alert" className="mt-1 block text-destructive">
            {visibleError}
          </span>
        ) : null}
      </>
    ),
    actions:
      model.actions.resumeNow ||
      continueOnAccount ||
      autoResume ||
      model.actions.snoozeUntilReset ? (
        <>
          {continueOnAccount ? (
            <Button
              size="xs"
              disabled={pending !== null}
              onClick={() => void handOff()}
              title={`Send "Continue where you left off." on ${continueOnAccount.label}, with this conversation as context`}
            >
              {pending === "handoff" ? "Switching…" : `Continue on ${continueOnAccount.label}`}
            </Button>
          ) : null}
          {model.actions.resumeNow ? (
            <Button
              size="xs"
              // One primary action: continuing on another account, when offered.
              variant={continueOnAccount ? "outline" : "default"}
              disabled={pending !== null}
              onClick={() => void resumeNow()}
            >
              {pending === "resume" ? "Resuming…" : "Resume now"}
            </Button>
          ) : null}
          {autoResume ? (
            <Button
              size="xs"
              variant="outline"
              disabled={pending !== null}
              onClick={() => void configure(!autoResume.scheduled)}
            >
              {autoResume.scheduled ? "Cancel auto-resume" : "Resume at reset"}
            </Button>
          ) : null}
          {model.actions.snoozeUntilReset ? (
            <Button
              size="xs"
              variant="outline"
              disabled={pending !== null}
              onClick={() => void snooze()}
            >
              Snooze until reset
            </Button>
          ) : null}
        </>
      ) : undefined,
  };
}
