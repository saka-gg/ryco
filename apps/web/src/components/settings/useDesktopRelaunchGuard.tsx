import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { i18n } from "@ryco/client-runtime/i18n";
import { settingsUpdatesMessages } from "@ryco/client-runtime/i18n/messages/settingsUpdates";
import type { DesktopBridge, DesktopHubLaunchConfig } from "@ryco/contracts";

import { countActiveDesktopTurns } from "../../desktopRelaunchGuard.logic";
import { useTranslation } from "../../i18n";
import {
  createDesktopRelaunchScheduler,
  type DesktopRelaunchChange,
} from "../../desktopRelaunchScheduler";
import {
  fetchHubStatus,
  readPrimaryEnvironmentDescriptor,
  resumeHubConnector,
} from "../../environments/primary";
import {
  selectBootstrapCompleteForEnvironment,
  selectSidebarThreadsAcrossEnvironments,
  useStore,
} from "../../store";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { errorMessage } from "~/lib/errorMessage";

/**
 * Agent turns on this desktop's own backend; remote environments keep running.
 * `null` until the local environment is known and live: ask rather than
 * assume none.
 */
function readActiveDesktopTurnCount(): number | null {
  const state = useStore.getState();
  const localEnvironmentId = readPrimaryEnvironmentDescriptor()?.environmentId ?? null;
  return countActiveDesktopTurns(
    selectSidebarThreadsAcrossEnvironments(state),
    localEnvironmentId,
    selectBootstrapCompleteForEnvironment(state, localEnvironmentId),
  );
}

/** The translator for the language showing now, for notices raised outside React. */
const translateNow = () => i18n.translator(i18n.getSnapshot(), settingsUpdatesMessages);

function reportRelaunchFailure(error: unknown): void {
  const t = translateNow();
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: t("relaunch.failedTitle"),
      description: errorMessage(error, t("relaunch.failedDescription")),
    }),
  );
}

let waitingToastId: ReturnType<typeof toastManager.add> | null = null;

/**
 * However the operator dismisses the waiting notice (its close button, a swipe,
 * or Escape), the wait stops. Removing the notice itself is not a dismissal.
 */
function handleWaitingNoticeClosed(): void {
  if (waitingToastId === null) return;
  waitingToastId = null;
  desktopRelaunchScheduler.cancel();
}

async function restartDesktop(): Promise<void> {
  const restartApp = window.desktopBridge?.restartApp;
  if (!restartApp) throw new Error(translateNow()("relaunch.unavailable"));
  await restartApp();
}

/** One app-wide relaunch, so a change deferred from one settings page survives leaving it. */
export const desktopRelaunchScheduler = createDesktopRelaunchScheduler({
  readActiveTurns: readActiveDesktopTurnCount,
  subscribe: (listener) => useStore.subscribe(listener),
  restart: restartDesktop,
  present: (waiting) => {
    if (waiting === null) {
      const toastId = waitingToastId;
      waitingToastId = null;
      if (toastId !== null) toastManager.close(toastId);
      return;
    }
    const t = translateNow();
    const notice = stackedThreadToast({
      type: "info",
      title: t("relaunch.waitingTitle"),
      description:
        waiting.activeTurns === null
          ? t("relaunch.waitingDescriptionUnknown")
          : t("relaunch.waitingDescription", { count: waiting.activeTurns }),
      timeout: 0,
      actionProps: {
        children: t("relaunch.now"),
        onClick: () => void desktopRelaunchScheduler.relaunchNow().catch(reportRelaunchFailure),
      },
    });
    // The manager's own close callback, unlike the close button's, also runs
    // for a swipe or Escape.
    const options = { ...notice, onClose: handleWaitingNoticeClosed };
    if (waitingToastId === null) waitingToastId = toastManager.add(options);
    else toastManager.update(waitingToastId, options);
  },
  onError: reportRelaunchFailure,
});

/**
 * `applied`: the running backend already served the change, so it was saved
 * and nothing relaunched. The caller is still alive and must settle its own
 * pending state.
 */
export type DesktopRelaunchOutcome = "relaunched" | "applied" | "scheduled" | "cancelled";

/** The relaunch for changes Desktop has already saved: nothing is left to save. */
export function savedChangeRelaunch(restartApp: () => Promise<void>): DesktopRelaunchChange {
  return async (timing) => {
    if (timing === "now") await restartApp();
  };
}

/**
 * Save a Hub launch change; Desktop relaunches now, or waits when deferred. A
 * change the running backend already serves, such as reverting a deferred
 * one, relaunches nothing.
 */
export function hubLaunchChange(
  bridge: Pick<DesktopBridge, "setHubLaunchConfig">,
  input: Omit<Parameters<DesktopBridge["setHubLaunchConfig"]>[0], "deferRelaunch">,
): DesktopRelaunchChange {
  return async (timing) => {
    const result = await bridge.setHubLaunchConfig(
      timing === "deferred" ? { ...input, deferRelaunch: true } : input,
    );
    if (timing === "now" && !result.relaunching) return "applied";
  };
}

type GuardRelaunch = (
  change: DesktopRelaunchChange,
  options?: { readonly beforePrompt?: () => void },
) => Promise<DesktopRelaunchOutcome>;

/**
 * Finish account setup when it saved Hub settings the running backend lacks.
 *
 * A standby connector serves account setup in place, so this is normally a
 * no-op. A connector the operator turned off in this run comes back in place;
 * one that was off when Ryco started needs a relaunch, which goes through the
 * same running-turn question as every other relaunch.
 */
export async function relaunchIfHubRestartRequired(input: {
  readonly bridge: Pick<DesktopBridge, "getHubLaunchConfig" | "restartApp">;
  readonly guardRelaunch: GuardRelaunch;
}): Promise<DesktopHubLaunchConfig | null> {
  let config: DesktopHubLaunchConfig;
  try {
    config = await input.bridge.getHubLaunchConfig();
  } catch {
    return null;
  }
  const restartApp = input.bridge.restartApp;
  // Main already saved the change; only the relaunch is left to time.
  if (config.restartRequired === true && restartApp) {
    await input.guardRelaunch(savedChangeRelaunch(restartApp));
  } else if (config.enabled) {
    await resumePausedHubConnector();
  }
  return config;
}

/** Signing in turns this computer's connection on again. Best effort: its row offers it too. */
async function resumePausedHubConnector(): Promise<void> {
  try {
    if ((await fetchHubStatus()).paused === true) await resumeHubConnector();
  } catch {
    // The connection row shows what became of it.
  }
}

interface PendingRelaunch {
  readonly activeTurns: number | null;
  readonly change: DesktopRelaunchChange;
  readonly resolve: (outcome: DesktopRelaunchOutcome) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * Ask before a desktop relaunch would stop running agent turns.
 *
 * `guardRelaunch` applies the change and relaunches at once when nothing is
 * running. Otherwise it asks whether to restart now, save the change and
 * restart once the turns finish, or keep the current configuration. It
 * resolves with what happened and rejects only when the change could not be
 * saved or a relaunch that ran now failed, so callers keep their own error
 * handling.
 * Render `dialog` once in the calling component.
 */
export function useDesktopRelaunchGuard(): {
  readonly guardRelaunch: GuardRelaunch;
  readonly dialog: ReactNode;
} {
  const t = useTranslation(settingsUpdatesMessages);
  const [pending, setPendingState] = useState<PendingRelaunch | null>(null);
  const [answering, setAnswering] = useState<"now" | "deferred" | null>(null);
  // Event handlers and the unmount cleanup read the question they answer here.
  const pendingRef = useRef<PendingRelaunch | null>(null);
  const setPending = useCallback((next: PendingRelaunch | null) => {
    pendingRef.current = next;
    setPendingState(next);
  }, []);

  // A component that unmounts mid-question has nobody left to answer it.
  useEffect(() => () => pendingRef.current?.resolve("cancelled"), []);

  const guardRelaunch = useCallback(
    async (
      change: DesktopRelaunchChange,
      options?: { readonly beforePrompt?: () => void },
    ): Promise<DesktopRelaunchOutcome> => {
      const activeTurns = readActiveDesktopTurnCount();
      if (activeTurns === 0) {
        return (await desktopRelaunchScheduler.relaunchNow(change)) ? "relaunched" : "applied";
      }
      options?.beforePrompt?.();
      return new Promise<DesktopRelaunchOutcome>((resolve, reject) => {
        setPending({ activeTurns, change, resolve, reject });
      });
    },
    [setPending],
  );

  const settle = useCallback(
    (outcome: DesktopRelaunchOutcome) => {
      pendingRef.current?.resolve(outcome);
      setPending(null);
    },
    [setPending],
  );

  const answer = async (timing: "now" | "deferred") => {
    const current = pendingRef.current;
    if (current === null) return;
    setAnswering(timing);
    try {
      if (timing === "now") {
        const relaunching = await desktopRelaunchScheduler.relaunchNow(current.change);
        current.resolve(relaunching ? "relaunched" : "applied");
      } else {
        // Saved before waiting, so quitting or crashing first cannot drop it.
        await desktopRelaunchScheduler.scheduleAfterActiveTurns(current.change);
        current.resolve("scheduled");
      }
    } catch (error) {
      current.reject(error);
    } finally {
      setAnswering(null);
      setPending(null);
    }
  };

  const dialog = (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open && answering === null) settle("cancelled");
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("relaunch.dialogTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {pending === null
              ? null
              : pending.activeTurns === null
                ? t("relaunch.dialogDescriptionUnknown")
                : t("relaunch.dialogDescription", { count: pending.activeTurns })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose
            disabled={answering !== null}
            render={<Button variant="outline" disabled={answering !== null} />}
          >
            {t("relaunch.cancel")}
          </AlertDialogClose>
          <Button
            variant="outline"
            disabled={answering !== null}
            onClick={() => void answer("deferred")}
          >
            {t("relaunch.afterFinish")}
          </Button>
          <Button
            variant="destructive"
            disabled={answering !== null}
            onClick={() => void answer("now")}
          >
            {answering === "now" ? t("relaunch.restarting") : t("relaunch.now")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );

  return { guardRelaunch, dialog };
}
