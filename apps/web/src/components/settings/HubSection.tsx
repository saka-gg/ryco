import { settingsAccountMessages } from "@ryco/client-runtime/i18n/messages/settingsAccount";
import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type {
  DesktopHubLaunchConfig,
  DesktopHostedIdentityState,
  HubConnectorStatus,
  HubEnrollmentCeremonyDetail,
  HubIdentitySummary,
} from "@ryco/contracts";
import relayArchitectureGuideUrl from "../../../../../docs/relay-architecture.html?url";
import {
  createVisibilityAwarePoller,
  type VisibilityAwarePoller,
} from "../../lib/visibilityPolling";
import { webAppLifecycle } from "../../platform/appLifecycle";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  cancelHubEnrollment,
  fetchHubEnrollment,
  fetchHubIdentity,
  fetchHubStatus,
  leaveHub,
  pauseHubConnector,
  resumeHubConnector,
  startHubEnrollment,
} from "~/environments/primary";
import { AnimatedHeight } from "../AnimatedHeight";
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
import { DataList, DataListItem } from "../ui/data-list";
import { Input } from "../ui/input";
import { HubAdvancedOptions } from "./HubAdvancedOptions";
import { HubNearbyRows } from "./HubNearbyRows";
import { AccountKeysMissingRow, WindowsFirewallRow, WithoutChipRow } from "./WindowsSettingsRows";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { SignedInAccountRows } from "./hub/SignedInAccountRows";
import {
  hubLaunchChange,
  relaunchIfHubRestartRequired,
  savedChangeRelaunch,
  useDesktopRelaunchGuard,
} from "./useDesktopRelaunchGuard";
import { canEditHubOrigin, presentHubStatus, type HubAction } from "./hubStatus";
import {
  clearHubEnrollmentIntent,
  consumeHubEnrollmentIntent,
  offeredHubAction,
  presentComputerJoin,
  presentHubSetup,
  recordHubEnrollmentIntent,
} from "./hubSetup.logic";
import { errorMessage } from "~/lib/errorMessage";

/**
 * Matches the diagnostics panel's cadence.
 *
 * One interval for every state. Polling faster while awaiting approval cannot
 * surface an approval sooner because the server's own enrollment poll runs at the
 * Hub-dictated interval, and this only reads the resulting local snapshot.
 */
const HUB_STATUS_POLL_MS = 5_000;

/** How long a snapshot may age before the panel stops presenting it as current. */
const STALE_AFTER_MS = 15_000;

type HubSnapshot = {
  readonly status: HubConnectorStatus;
  readonly identity: HubIdentitySummary;
  readonly enrollment: HubEnrollmentCeremonyDetail | null;
  readonly readAt: number;
};

/** A product name every language keeps. */
const GITHUB = "GitHub";

function readIntentStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function HubSection({
  desktopBridge,
  part = "all",
  children,
}: {
  readonly desktopBridge: typeof window.desktopBridge;
  /**
   * `account`: the person's Hub account on this computer, in Settings → Account.
   * `computer`: this computer's own connection to the Hub, on its page under
   * Access. The frozen phone tier shows both as one.
   */
  readonly part?: "all" | "account" | "computer";
  /** Rows of the same section that need nothing of the connector itself. */
  readonly children?: ReactNode;
}) {
  const t = useTranslation(settingsAccountMessages);
  const th = useTranslation(settingsHubMessages);
  const formatters = useLocaleFormatters();
  const nowMs = useRelativeTimeTick(1_000);
  const [snapshot, setSnapshot] = useState<HubSnapshot | null>(null);
  const [config, setConfig] = useState<DesktopHubLaunchConfig | null>(null);
  const [nodeNameDraft, setNodeNameDraft] = useState("");
  const [nodeNameError, setNodeNameError] = useState<string | null>(null);
  const [savingNodeName, setSavingNodeName] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<HubAction | null>(null);
  const [savingFileFallback, setSavingFileFallback] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [addingNearby, setAddingNearby] = useState(false);
  const [hostedIdentity, setHostedIdentity] = useState<DesktopHostedIdentityState | null>(null);
  const [hostedIdentityPending, setHostedIdentityPending] = useState(false);
  const [hostedIdentityError, setHostedIdentityError] = useState<string | null>(null);
  const [hostedGitHubPending, setHostedGitHubPending] = useState(false);
  const [hostedGitHubError, setHostedGitHubError] = useState<string | null>(null);
  const [hostedGitHubDisconnectOpen, setHostedGitHubDisconnectOpen] = useState(false);
  const [hostedGitHubStepUp, setHostedGitHubStepUp] = useState<"connect" | "disconnect" | null>(
    null,
  );
  const [hostedGitHubTotpCode, setHostedGitHubTotpCode] = useState("");
  // The Hub's account pages: username, email, passkeys, sessions. `/account` is
  // a documented Hub address (docs/hosted-hub-client.md).
  const accountPagesUrl = config?.origin ? new URL("/account", config.origin).toString() : null;
  const securityUrl = config?.origin
    ? new URL("/account/security", config.origin).toString()
    : null;
  const mountedRef = useRef(true);
  const pollerRef = useRef<VisibilityAwarePoller | null>(null);
  const { guardRelaunch, dialog: relaunchGuardDialog } = useDesktopRelaunchGuard();
  const { copyToClipboard } = useCopyToClipboard();
  // Same derivation the pairing rows use: clipboard writes need a secure context.
  const canCopyToClipboard =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    navigator.clipboard?.writeText != null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [status, identity] = await Promise.all([fetchHubStatus(), fetchHubIdentity()]);
      // Only ask for the ceremony when one can exist; a 404 is the normal answer
      // otherwise and would be noise on every poll.
      const enrollment = status.state === "awaiting_approval" ? await fetchHubEnrollment() : null;
      if (!mountedRef.current) return;
      setSnapshot({ status, identity, enrollment, readAt: Date.now() });
      setError(null);
    } catch (cause) {
      if (!mountedRef.current) return;
      // Keep the last good snapshot, but stop calling it current. See the
      // staleness note below. Never let a dead control plane keep rendering
      // "Connected".
      setError(errorMessage(cause, t("error.readStatus")));
    }
  }, [t]);

  useEffect(() => {
    const poller = createVisibilityAwarePoller({
      lifecycle: webAppLifecycle,
      run: refresh,
      resolveDelayMs: () => HUB_STATUS_POLL_MS,
      jitterRatio: 0.1,
    });
    pollerRef.current = poller;
    return () => {
      if (pollerRef.current === poller) pollerRef.current = null;
      poller.stop();
    };
  }, [refresh]);

  const refreshCurrent = useCallback(() => pollerRef.current?.refresh() ?? refresh(), [refresh]);

  // A change saved for a deferred relaunch is what the panel shows until then.
  const enrolled = snapshot?.identity.enrolled ?? null;
  const reloadConfig = useCallback(async () => {
    if (!desktopBridge) return;
    try {
      const value = await desktopBridge.getHubLaunchConfig();
      if (mountedRef.current) setConfig(value);
    } catch {
      // Keep the last good configuration; the next mount reads it again.
    }
  }, [desktopBridge]);

  useEffect(() => {
    if (!desktopBridge) return;
    void desktopBridge
      .getHubLaunchConfig()
      .then((value) => {
        if (!mountedRef.current) return;
        setConfig(value);
        setNodeNameDraft(value.nodeName ?? "");
        setConfigError(null);
      })
      .catch((cause: unknown) => {
        if (!mountedRef.current) return;
        setConfigError(errorMessage(cause, t("error.readConfig")));
      });
  }, [desktopBridge, t]);

  useEffect(() => {
    if (!desktopBridge?.getHostedIdentityState) return;
    void desktopBridge
      .getHostedIdentityState()
      .then((value) => {
        if (!mountedRef.current) return;
        setHostedIdentity(value);
        setHostedIdentityError(null);
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setHostedIdentity({ status: "unavailable" });
        setHostedIdentityError(t("error.readIdentity"));
      });
    // Read again when the backend gains or loses its Hub identity: a computer
    // that joined after a restart did so without this panel asking.
  }, [desktopBridge, t, enrolled]);

  const runHostedIdentityAction = useCallback(
    async (action: "connect" | "disconnect") => {
      const invoke =
        action === "connect"
          ? desktopBridge?.connectHostedIdentity
          : desktopBridge?.disconnectHostedIdentity;
      if (!invoke) return;
      setHostedIdentityPending(true);
      setHostedIdentityError(null);
      try {
        const next = await invoke();
        if (!mountedRef.current) return;
        setHostedIdentity(next);
        // The connection row follows at once, not at its next poll.
        void refreshCurrent();
        if (action === "connect" && desktopBridge) {
          const latest = await relaunchIfHubRestartRequired({
            bridge: desktopBridge,
            guardRelaunch,
          });
          if (latest !== null && mountedRef.current) setConfig(latest);
        }
      } catch {
        if (!mountedRef.current) return;
        setHostedIdentity({ status: "unavailable" });
        setHostedIdentityError(
          action === "connect" ? t("error.secureSetup") : t("error.clearSession"),
        );
      } finally {
        if (mountedRef.current) setHostedIdentityPending(false);
      }
    },
    [desktopBridge, guardRelaunch, refreshCurrent, t],
  );

  const signInWithoutChip = useCallback(async () => {
    if (!desktopBridge) return;
    setHostedIdentityPending(true);
    try {
      await desktopBridge.setHubLaunchConfig({ accountKeysWithoutChip: true });
      await reloadConfig();
    } catch {
      if (!mountedRef.current) return;
      setHostedIdentityPending(false);
      setHostedIdentityError(t("error.secureSetup"));
      return;
    }
    await runHostedIdentityAction("connect");
  }, [desktopBridge, reloadConfig, runHostedIdentityAction, t]);

  const endKeysWithoutChip = useCallback(async () => {
    if (!desktopBridge) return;
    await guardRelaunch(hubLaunchChange(desktopBridge, { accountKeysWithoutChip: false }));
    await reloadConfig();
  }, [desktopBridge, guardRelaunch, reloadConfig]);

  const runHostedGitHubAction = useCallback(
    async (action: "connect" | "disconnect", totpCode?: string) => {
      const invoke =
        action === "connect"
          ? desktopBridge?.connectHostedGitHub
          : desktopBridge?.disconnectHostedGitHub;
      if (!invoke) return;
      setHostedGitHubPending(true);
      setHostedGitHubError(null);
      try {
        const result = await invoke(totpCode ? { totpCode } : undefined);
        if (!mountedRef.current) return;
        setHostedIdentity(result.state);
        if (result.outcome === "step-up-required") {
          setHostedGitHubStepUp(action);
          setHostedGitHubTotpCode("");
        } else {
          setHostedGitHubStepUp(null);
          setHostedGitHubTotpCode("");
          setHostedGitHubDisconnectOpen(false);
          if (result.outcome === "last-primary-credential") {
            setHostedGitHubError(t("error.githubLastMethod"));
          } else if (result.outcome === "unavailable") {
            setHostedGitHubError(t("error.githubUnavailable"));
          }
        }
      } catch {
        if (mountedRef.current) {
          setHostedGitHubError(t("error.githubUnavailable"));
        }
      } finally {
        if (mountedRef.current) setHostedGitHubPending(false);
      }
    },
    [desktopBridge, t],
  );

  const presentation =
    snapshot === null ? null : presentHubStatus(t, snapshot.status, snapshot.identity, nowMs);
  const setup = presentHubSetup({
    config,
    bridgeOffersAccountSetup:
      desktopBridge?.getHostedIdentityState !== undefined &&
      desktopBridge.connectHostedIdentity !== undefined,
    identity: snapshot?.identity ?? null,
    action: presentation?.action ?? null,
  });
  // Without native account setup, turning the connector on is the first step of
  // the device-code ceremony, so enrolment continues on its own afterwards.
  const enrollAfterEnable = setup.path === "device-code" && snapshot?.identity.enrolled === "none";

  const runAction = useCallback(
    async (action: HubAction) => {
      setPendingAction(action);
      setError(null);
      try {
        switch (action) {
          case "enroll":
            // A standby connector only runs while no identity exists. Record
            // that this installation now enrols, so the next launch keeps the
            // connector on for the identity it is about to create, without
            // restarting the backend that already serves it. Main validates
            // standby itself, so this does not wait for the launch config to
            // load, and an enable it cannot record stops the enrollment: the
            // new identity would otherwise go offline at the next restart.
            if (config?.enabled !== true && desktopBridge) {
              await desktopBridge
                .setHubLaunchConfig({ enabled: true, applyOnNextLaunch: true })
                .catch(() => {
                  throw new Error(t("error.enableFailed"));
                });
              if (mountedRef.current) {
                setConfig((current) => (current === null ? null : { ...current, enabled: true }));
              }
            }
            await startHubEnrollment();
            break;
          case "cancel-enrollment":
            clearHubEnrollmentIntent(readIntentStorage());
            await cancelHubEnrollment();
            break;
          case "retry":
            await resumeHubConnector();
            break;
          case "leave":
            await leaveHub();
            break;
          case "disable":
            // At once: the connection closes and nothing retries. Then the
            // next launch is told to stay off too.
            if (!desktopBridge) return;
            clearHubEnrollmentIntent(readIntentStorage());
            await pauseHubConnector();
            await refreshCurrent();
            await desktopBridge.setHubLaunchConfig({ enabled: false }).catch(() => {
              throw new Error(t("error.turnOffNotSaved"));
            });
            await reloadConfig();
            return;
          case "enable": {
            if (!desktopBridge) return;
            if (snapshot?.status.paused === true) {
              // Turned off in this run: the same connector connects again.
              if (enrollAfterEnable) {
                recordHubEnrollmentIntent(readIntentStorage(), Date.now());
              }
              await desktopBridge.setHubLaunchConfig({ enabled: true });
              await resumeHubConnector();
              await reloadConfig();
              break;
            }
            // A relaunch ends this renderer. A cancelled one changed nothing; a
            // deferred one saved the change, which the panel then shows, as it
            // does one the running backend already served without a relaunch.
            const save = hubLaunchChange(desktopBridge, { enabled: true });
            const outcome = await guardRelaunch(async (timing) => {
              if (enrollAfterEnable) {
                recordHubEnrollmentIntent(readIntentStorage(), Date.now());
              } else {
                clearHubEnrollmentIntent(readIntentStorage());
              }
              await save(timing);
            });
            if (outcome === "scheduled" || outcome === "applied") await reloadConfig();
            return;
          }
          case "restart": {
            const restartApp = desktopBridge?.restartApp;
            if (!restartApp) throw new Error(t("error.restartUnavailable"));
            await guardRelaunch(savedChangeRelaunch(restartApp));
            return;
          }
          case "open-hub": {
            // The origin root only. The node derives exactly one route from the
            // origin, so synthesising an approval path would invent a Hub
            // routing detail there is no contract for.
            const origin = config?.origin;
            if (origin) window.open(origin, "_blank", "noopener,noreferrer");
            return;
          }
          default:
            return;
        }
        await refreshCurrent();
      } catch (cause) {
        if (!mountedRef.current) return;
        setError(errorMessage(cause, t("error.generic")));
      } finally {
        if (mountedRef.current) setPendingAction(null);
      }
    },
    [
      config,
      desktopBridge,
      enrollAfterEnable,
      guardRelaunch,
      refreshCurrent,
      reloadConfig,
      snapshot?.status.paused,
      t,
    ],
  );

  // Turning the connector on relaunched Ryco; finish what the operator started
  // once the restarted connector is ready to enrol. The intent is taken once,
  // so a cancelled or failed enrolment never restarts itself.
  const connectorState = snapshot?.status.state;
  // Saved settings waiting on a restart hold it back, as they hold back the
  // Start enrollment button (see `offeredHubAction`).
  const restartRequired = config?.restartRequired === true;
  useEffect(() => {
    if (connectorState !== "enrolling" || !enrollAfterEnable || pendingAction !== null) return;
    if (restartRequired) return;
    if (!consumeHubEnrollmentIntent(readIntentStorage(), Date.now())) return;
    void runAction("enroll");
  }, [connectorState, enrollAfterEnable, pendingAction, restartRequired, runAction]);

  const resetHubAddress = useCallback(async () => {
    if (!desktopBridge) return;
    setPendingAction("restart");
    try {
      const outcome = await guardRelaunch(hubLaunchChange(desktopBridge, { resetOrigin: true }));
      if (outcome === "scheduled" || outcome === "applied") await reloadConfig();
      if (outcome !== "relaunched" && mountedRef.current) setPendingAction(null);
    } catch (cause) {
      if (!mountedRef.current) return;
      setError(errorMessage(cause, t("error.saveOrigin")));
      setPendingAction(null);
    }
  }, [desktopBridge, guardRelaunch, reloadConfig, t]);

  const updateNodeNameDraft = useCallback(
    (value: string) => {
      setNodeNameDraft(value);
      setNodeNameError(value.trim().length > 100 ? t("error.nodeNameLength") : null);
    },
    [t],
  );

  const saveNodeName = useCallback(async () => {
    if (!desktopBridge) return;
    const nodeName = nodeNameDraft.trim();
    if (nodeName.length > 100) {
      setNodeNameError(t("error.nodeNameLength"));
      return;
    }

    setSavingNodeName(true);
    setNodeNameError(null);
    try {
      const outcome = await guardRelaunch(
        hubLaunchChange(desktopBridge, { nodeName: nodeName === "" ? null : nodeName }),
      );
      if (outcome === "scheduled" || outcome === "applied") await reloadConfig();
      if (outcome !== "relaunched" && mountedRef.current) setSavingNodeName(false);
    } catch (cause) {
      if (!mountedRef.current) return;
      setNodeNameError(errorMessage(cause, t("error.saveNodeName")));
      setSavingNodeName(false);
    }
  }, [desktopBridge, guardRelaunch, nodeNameDraft, reloadConfig, t]);

  const setFileSecretStoreFallback = useCallback(
    async (enabled: boolean) => {
      if (!desktopBridge) return;
      const confirmed = await desktopBridge.confirm(
        enabled ? t("confirm.allowFileStore") : t("confirm.stopFileStore"),
      );
      if (!confirmed || !mountedRef.current) return;
      setSavingFileFallback(true);
      setConfigError(null);
      try {
        const outcome = await guardRelaunch(
          hubLaunchChange(desktopBridge, { allowFileSecretStore: enabled }),
        );
        if (outcome === "scheduled" || outcome === "applied") await reloadConfig();
        if (outcome !== "relaunched" && mountedRef.current) setSavingFileFallback(false);
      } catch (cause) {
        if (!mountedRef.current) return;
        setConfigError(errorMessage(cause, t("error.saveKeyStorage")));
        setSavingFileFallback(false);
      }
    },
    [desktopBridge, guardRelaunch, reloadConfig, t],
  );

  const openRelayGuide = useCallback(async () => {
    if (!desktopBridge) return;
    try {
      const guideUrl = new URL(relayArchitectureGuideUrl, window.location.href).toString();
      const opened = await desktopBridge.openExternal(guideUrl);
      if (!opened) throw new Error(t("error.guideNotOpened"));
      setConfigError(null);
    } catch (cause) {
      if (!mountedRef.current) return;
      setConfigError(errorMessage(cause, t("error.openGuide")));
    }
  }, [desktopBridge, t]);

  if (!desktopBridge) return null;

  const stale = snapshot !== null && nowMs - snapshot.readAt > STALE_AFTER_MS;
  const editable = snapshot === null ? false : canEditHubOrigin(snapshot.identity);
  const originSource = config?.originSource ?? "default";
  const nodeNameChanged = nodeNameDraft.trim() !== (config?.nodeName ?? "");
  const automaticNativeSetupWaiting = setup.automaticNativeSetupWaiting;
  // Without an account to sign in to here, joining the Hub is this computer's connection to it.
  const canSignIn = setup.showAccountRow || config?.hostedIdentityMissing === "no-tpm";
  const showConnection = part !== "account" || !canSignIn;
  const showAccount = part !== "computer";
  const join = presentComputerJoin({ identity: hostedIdentity, automaticNativeSetupWaiting });
  const joinText = join.problem === null ? th("join.waiting") : th(`join.problem.${join.problem}`);
  const signedIn = part === "account" && hostedIdentity?.status === "ready" && !join.waiting;
  // Signing in, or adding a computer that stayed out: the one step there is.
  const joinButton = (variant: "default" | "outline") =>
    hostedIdentity === null || (!join.waiting && hostedIdentity.status === "ready") ? null : (
      <Button
        size="xs"
        variant={variant}
        disabled={hostedIdentityPending || !desktopBridge.connectHostedIdentity}
        onClick={() => void runHostedIdentityAction("connect")}
      >
        {!join.waiting
          ? hostedIdentityPending
            ? t("account.openingBrowser")
            : t("account.connect")
          : hostedIdentityPending
            ? th("join.adding")
            : th(`join.action.${join.action}`)}
      </Button>
    );
  // This computer's own page has no account row to send the person to.
  const joinsHere = part === "computer" && setup.showAccountRow;
  // Before there is an account the ways to one belong together, the Hub's address with them.
  const joining = snapshot !== null && editable;
  const showAddress = part !== "account" || joining;

  const renderAction = (action: HubAction, variant: "outline" | "destructive-outline") =>
    action === "none" ? null : (
      <Button
        size="xs"
        variant={variant}
        disabled={pendingAction !== null}
        onClick={() => {
          if (action === "leave") {
            setLeaveOpen(true);
            return;
          }
          void runAction(action);
        }}
      >
        {pendingAction === action ? t("action.working") : t(`action.${action}`)}
      </Button>
    );

  return (
    <SettingsSection title={t(part === "account" ? "account.title" : "hub.title")}>
      {showConnection ? (
        <SettingsRow
          title={t("hub.connection")}
          description={
            automaticNativeSetupWaiting ? (
              join.waiting ? (
                joinText
              ) : (
                t("hub.connectAccountBelow")
              )
            ) : presentation === null ? (
              t("hub.loading")
            ) : (
              <>
                {presentation.detail === null || addingNearby
                  ? t("hub.connectionDescription")
                  : presentation.detail}
                {part === "computer" &&
                snapshot?.identity.enrolled !== "none" &&
                snapshot?.status.state !== "disabled" ? (
                  <span className="block">{t("hub.connectionSeparate")}</span>
                ) : null}
              </>
            )
          }
          status={
            <>
              {presentation === null ? null : (
                <span className="flex items-center gap-1.5">
                  <span
                    className={`inline-block size-2 shrink-0 rounded-full ${
                      stale
                        ? "bg-muted-foreground/40"
                        : presentation.dot === "success"
                          ? "bg-success"
                          : presentation.dot === "warning"
                            ? "bg-warning"
                            : presentation.dot === "destructive"
                              ? "bg-destructive"
                              : "bg-muted-foreground/40"
                    }`}
                    aria-hidden
                  />
                  {stale
                    ? t("hub.stale", {
                        status: presentation.headline,
                        seconds: Math.round((nowMs - snapshot.readAt) / 1000),
                      })
                    : automaticNativeSetupWaiting
                      ? join.waiting
                        ? th("join.status.waiting")
                        : t("hub.readyForAccount")
                      : presentation.headline}
                </span>
              )}
              {/* A computer that has an identity and still stayed out says so here too. */}
              {joinsHere && join.waiting && !automaticNativeSetupWaiting ? (
                <span className="block text-warning">{joinText}</span>
              ) : null}
              {joinsHere && join.joined && snapshot?.identity.enrolled === "active" ? (
                <span className="block">{th("join.joined")}</span>
              ) : null}
              {joinsHere && hostedIdentityError ? (
                <span className="block text-destructive">{hostedIdentityError}</span>
              ) : null}
              {error ? <span className="block text-destructive">{error}</span> : null}
              {restartRequired ? (
                <span className="block text-warning">{t("hub.restartRequired")}</span>
              ) : null}
            </>
          }
          control={
            presentation === null ? null : (
              <>
                {joinsHere && (join.waiting || automaticNativeSetupWaiting)
                  ? joinButton("default")
                  : null}
                {restartRequired && presentation.action !== "restart"
                  ? renderAction("restart", "outline")
                  : null}
                {renderAction(
                  offeredHubAction({
                    action: presentation.action,
                    automaticNativeSetupWaiting,
                    restartRequired,
                  }),
                  presentation.action === "leave" ? "destructive-outline" : "outline",
                )}
                {presentation.canTurnOff === true ? renderAction("disable", "outline") : null}
                {renderAction(
                  offeredHubAction({
                    action: presentation.secondaryAction,
                    automaticNativeSetupWaiting,
                    restartRequired,
                  }),
                  presentation.secondaryAction === "leave" ? "destructive-outline" : "outline",
                )}
              </>
            )
          }
        >
          {/* The row's own gap comes with what it shows, so nothing leaves none. */}
          <div className="-mt-3">
            <AnimatedHeight>
              {snapshot?.enrollment && !addingNearby ? (
                <div className="pt-3 pb-3.5">
                  <p className="pb-2 text-xs text-muted-foreground/80">{t("enrollment.compare")}</p>
                  {/* The same primitive, fields and order the approval screen uses.
                  A fingerprint that wraps differently on the two screens a
                  reviewer holds side by side is a security-review finding, so
                  `mono` owns that decision in one place rather than here. */}
                  <DataList className="rounded-[min(var(--radius-lg),0.625rem)] bg-muted/40 p-3">
                    <DataListItem term={t("enrollment.label")}>
                      {snapshot.enrollment.label}
                    </DataListItem>
                    <DataListItem term={t("enrollment.platform")}>
                      {`${snapshot.enrollment.platformOs} · ${snapshot.enrollment.platformArch}`}
                    </DataListItem>
                    <DataListItem term={t("enrollment.version")} mono>
                      {snapshot.enrollment.clientVersion}
                    </DataListItem>
                    <DataListItem term={t("enrollment.algorithm")}>
                      {snapshot.enrollment.algorithm}
                    </DataListItem>
                    <DataListItem term={t("enrollment.fingerprint")} mono>
                      {snapshot.enrollment.fingerprint}
                    </DataListItem>
                    <DataListItem term={t("enrollment.expires")}>
                      {formatters.date(snapshot.enrollment.expiresAt, "dateTime")}
                    </DataListItem>
                    {/* Copy belongs on the device code, not the fingerprint: the
                    Hub's entry point is a device-code field, and there is
                    nowhere to paste a fingerprint. */}
                    <DataListItem
                      term={t("enrollment.deviceCode")}
                      mono
                      action={
                        canCopyToClipboard ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => copyToClipboard(snapshot.enrollment!.deviceCode)}
                          >
                            {t("enrollment.copy")}
                          </Button>
                        ) : null
                      }
                    >
                      {snapshot.enrollment.deviceCode}
                    </DataListItem>
                  </DataList>
                  {/* The saved address is the running connector's only while no
                  saved change waits on a restart; never name another Hub. */}
                  <p className="pt-2 text-xs text-muted-foreground/80">
                    {config?.origin && !restartRequired
                      ? t("enrollment.approveAt", { origin: config.origin })
                      : t("enrollment.approveOnHub")}
                  </p>
                  <p className="pt-2 text-[11px] text-muted-foreground/70">
                    {t("enrollment.codeRoutesOnly")}
                  </p>
                  <p className="flex items-center gap-1.5 pt-2 text-xs text-warning">
                    <TriangleAlertIcon className="size-3.5 shrink-0" />
                    {t("enrollment.fingerprintDiffers")}
                  </p>
                </div>
              ) : null}
            </AnimatedHeight>
          </div>
        </SettingsRow>
      ) : null}

      {showAccount ? (
        <AccountKeysMissingRow
          missing={config?.hostedIdentityMissing}
          pending={hostedIdentityPending}
          failed={hostedIdentityError !== null}
          onCheckAgain={() => void reloadConfig()}
          onSignIn={() => void signInWithoutChip()}
        />
      ) : null}

      {signedIn ? (
        <SignedInAccountRows
          joined={join.joined}
          securityUrl={securityUrl}
          pending={hostedIdentityPending}
          failed={hostedIdentityError !== null}
          onSignOut={
            desktopBridge.disconnectHostedIdentity
              ? () => runHostedIdentityAction("disconnect")
              : null
          }
        />
      ) : setup.showAccountRow && showAccount ? (
        <SettingsRow
          title={t(
            part === "account" && hostedIdentity?.status !== "ready"
              ? "account.connect"
              : "account.title",
          )}
          description={
            hostedIdentity === null
              ? t("account.checking")
              : join.waiting
                ? joinText
                : hostedIdentity.status === "ready"
                  ? join.joined
                    ? th("join.joined")
                    : t("account.readyDescription")
                  : hostedIdentity.status === "signed-out"
                    ? t("account.signedOutDescription")
                    : t("account.failedDescription")
          }
          status={
            <>
              {hostedIdentity === null ? null : (
                <span className="flex items-center gap-1.5">
                  <span
                    className={`inline-block size-2 shrink-0 rounded-full ${
                      join.waiting
                        ? "bg-warning"
                        : hostedIdentity.status === "ready"
                          ? "bg-success"
                          : hostedIdentity.status === "unavailable"
                            ? "bg-warning"
                            : "bg-muted-foreground/40"
                    }`}
                    aria-hidden
                  />
                  {hostedIdentity.status === "ready"
                    ? join.waiting
                      ? th("join.status.waiting")
                      : join.joined
                        ? th("join.status.joined")
                        : t("account.status.complete")
                    : hostedIdentity.status === "unavailable"
                      ? t("account.status.attention")
                      : t("account.status.signedOut")}
                </span>
              )}
              {hostedIdentityError ? (
                <span className="block text-destructive">{hostedIdentityError}</span>
              ) : null}
            </>
          }
          control={
            hostedIdentity === null ? null : join.waiting ? (
              <div className="flex flex-wrap gap-2">
                {joinButton("default")}
                {/* Signing out and in again is one of the ways out, so it stays in reach. */}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={hostedIdentityPending || !desktopBridge.disconnectHostedIdentity}
                  onClick={() => void runHostedIdentityAction("disconnect")}
                >
                  {t("account.signOut")}
                </Button>
              </div>
            ) : hostedIdentity.status === "ready" ? (
              <div className="flex flex-wrap gap-2">
                {accountPagesUrl === null ? null : (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => window.open(accountPagesUrl, "_blank", "noopener,noreferrer")}
                  >
                    {t("account.manage")}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={hostedIdentityPending || !desktopBridge.disconnectHostedIdentity}
                  onClick={() => void runHostedIdentityAction("disconnect")}
                >
                  {hostedIdentityPending ? t("action.working") : t("account.signOut")}
                </Button>
              </div>
            ) : (
              <Button
                size="xs"
                variant={part === "account" ? "default" : "outline"}
                disabled={hostedIdentityPending || !desktopBridge.connectHostedIdentity}
                onClick={() => void runHostedIdentityAction("connect")}
              >
                {hostedIdentityPending
                  ? t("account.openingBrowser")
                  : hostedIdentity.status === "unavailable"
                    ? t("account.retrySetup")
                    : t("account.connect")}
              </Button>
            )
          }
        />
      ) : null}

      {showAccount ? (
        <WithoutChipRow state={config?.hostedIdentityWithoutChip} onEnd={endKeysWithoutChip} />
      ) : null}

      {part !== "account" || joining ? <HubNearbyRows onAdding={setAddingNearby} /> : null}

      {showAccount && hostedIdentity?.status === "ready" && hostedIdentity.github !== undefined ? (
        <SettingsRow
          title={
            hostedIdentity.github.identity
              ? `${GITHUB} · @${hostedIdentity.github.identity.login}`
              : GITHUB
          }
          description={
            hostedIdentity.github.identity ? t("github.linkedDescription") : t("github.description")
          }
          status={
            hostedGitHubError ? (
              <span className="block text-destructive">{hostedGitHubError}</span>
            ) : hostedIdentity.github.identity?.displayName ? (
              hostedIdentity.github.identity.displayName
            ) : null
          }
          control={
            !hostedIdentity.github.linkAvailable ? null : hostedIdentity.github.identity ? (
              <Button
                size="xs"
                variant="outline"
                disabled={hostedGitHubPending || !desktopBridge?.disconnectHostedGitHub}
                onClick={() => setHostedGitHubDisconnectOpen(true)}
              >
                {hostedGitHubPending ? t("action.working") : t("github.disconnect")}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                disabled={hostedGitHubPending || !desktopBridge?.connectHostedGitHub}
                onClick={() => void runHostedGitHubAction("connect")}
              >
                {hostedGitHubPending ? t("account.openingBrowser") : t("github.connect")}
              </Button>
            )
          }
        />
      ) : null}

      {showAddress && config !== null ? (
        <SettingsRow
          title={t("address.title")}
          description={
            originSource === "saved" && !editable
              ? t("address.savedEnrolled")
              : t(`address.${originSource}`)
          }
          control={
            <>
              <span className="break-all font-mono text-xs text-muted-foreground">
                {config.origin}
              </span>
              {originSource === "saved" && editable ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pendingAction !== null}
                  onClick={() => void resetHubAddress()}
                >
                  {t("address.useDefault")}
                </Button>
              ) : null}
            </>
          }
        />
      ) : null}

      {part === "account" || (part === "computer" && snapshot !== null && !editable) ? null : (
        <SettingsRow
          title={t("name.title")}
          description={
            editable
              ? t("name.description")
              : snapshot?.identity.enrolled === "pending"
                ? t("name.lockedPending")
                : t("name.lockedEnrolled")
          }
          status={
            nodeNameError ? <span className="block text-destructive">{nodeNameError}</span> : null
          }
          control={
            <>
              <Input
                value={nodeNameDraft}
                disabled={!editable || pendingAction !== null || savingNodeName}
                placeholder={t("name.placeholder")}
                aria-label={t("name.label")}
                className="w-64 text-xs"
                onChange={(event) => updateNodeNameDraft(event.currentTarget.value)}
              />
              {editable && nodeNameChanged && nodeNameError === null ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pendingAction !== null || savingNodeName}
                  onClick={() => void saveNodeName()}
                >
                  {savingNodeName ? t("name.saving") : t("name.saveAndRestart")}
                </Button>
              ) : null}
            </>
          }
        />
      )}

      {part === "all" && snapshot !== null && snapshot.status.state === "online" ? (
        <SettingsRow title={t("access.title")} description={t("access.description")} />
      ) : null}

      {children}

      {part === "account" ? null : <WindowsFirewallRow />}

      {part === "account" ? null : (
        <HubAdvancedOptions
          config={config}
          identity={snapshot?.identity ?? null}
          status={snapshot?.status ?? null}
          nowMs={nowMs}
          savingFileFallback={savingFileFallback || pendingAction !== null}
          configError={configError}
          onFileFallbackChange={(enabled) => void setFileSecretStoreFallback(enabled)}
          onOpenGuide={() => void openRelayGuide()}
        />
      )}

      {relaunchGuardDialog}

      <AlertDialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("leave.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("leave.description")}
              <br />
              <br />
              {t.rich("leave.notRevoked", {
                not: <strong key="not">{t("leave.not")}</strong>,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("leave.keep")}
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={pendingAction !== null}
              onClick={() => {
                setLeaveOpen(false);
                void runAction("leave");
              }}
            >
              {t("leave.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      <AlertDialog open={hostedGitHubDisconnectOpen} onOpenChange={setHostedGitHubDisconnectOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("github.disconnectTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("github.disconnectDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("dialog.cancel")}
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={hostedGitHubPending}
              onClick={() => void runHostedGitHubAction("disconnect")}
            >
              {t("github.disconnectConfirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      <AlertDialog
        open={hostedGitHubStepUp !== null}
        onOpenChange={(open) => {
          if (!open && !hostedGitHubPending) {
            if (hostedGitHubStepUp === "connect") {
              void desktopBridge?.cancelHostedGitHubConnection?.();
            }
            setHostedGitHubStepUp(null);
            setHostedGitHubTotpCode("");
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("stepUp.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("stepUp.description")}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6 pb-4">
            <Input
              aria-label={t("stepUp.codeLabel")}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={16}
              value={hostedGitHubTotpCode}
              onChange={(event) =>
                setHostedGitHubTotpCode(event.currentTarget.value.replace(/\D/gu, ""))
              }
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("dialog.cancel")}
            </AlertDialogClose>
            <Button
              disabled={hostedGitHubPending || hostedGitHubTotpCode.length < 6}
              onClick={() => {
                if (hostedGitHubStepUp !== null) {
                  void runHostedGitHubAction(hostedGitHubStepUp, hostedGitHubTotpCode);
                }
              }}
            >
              {t("stepUp.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}
