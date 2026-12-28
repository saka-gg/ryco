import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import type { DesktopComputerJoinProblem, DesktopHubLaunchConfig } from "@ryco/contracts";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n";
import { useDesktopWorkspaceState } from "../platform/desktopWorkspace";
import { useSettingsDialogStore } from "../settingsDialogStore";
import {
  relaunchIfHubRestartRequired,
  useDesktopRelaunchGuard,
} from "./settings/useDesktopRelaunchGuard";
import { presentComputerJoin } from "./settings/hubSetup.logic";
import { WithoutChipSignInDialog } from "./settings/WithoutChipSignInDialog";
import { Button } from "./ui/button";

function signInOffer(config: DesktopHubLaunchConfig): "sign-in" | "ask-first" | null {
  if (config.origin === null) return null;
  if (config.hostedIdentitySupported === true) return "sign-in";
  return config.hostedIdentityMissing === "no-tpm" ? "ask-first" : null;
}

/** Native main owns sign-in, protected storage, and automatic node setup. */
export function DesktopAccountConnect() {
  const workspace = useDesktopWorkspaceState();
  const t = useTranslation(settingsHubMessages);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  // Signed in, and this computer stayed out of the account: why, as main says it.
  const [stayedOut, setStayedOut] = useState<DesktopComputerJoinProblem | null>(null);
  // Native account setup only exists where main can run it. Elsewhere the node
  // enrols from Account settings, and this prompt would fail on every click. A
  // PC without a security chip can sign in once the person agreed to that.
  const [offer, setOffer] = useState<"sign-in" | "ask-first" | null>(null);
  const [asking, setAsking] = useState(false);
  const { guardRelaunch, dialog: relaunchGuardDialog } = useDesktopRelaunchGuard();
  const bridge = window.desktopBridge;
  const connect = bridge?.connectHostedIdentity;
  useEffect(() => {
    if (!bridge?.getHubLaunchConfig) return;
    let active = true;
    void bridge
      .getHubLaunchConfig()
      .then((config) => {
        if (active) setOffer(signInOffer(config));
      })
      .catch(() => {
        if (active) setOffer(null);
      });
    return () => {
      active = false;
    };
  }, [bridge]);
  const signedIn = workspace.status === "ready";
  const readIdentity = bridge?.getHostedIdentityState;
  useEffect(() => {
    if (!signedIn || !readIdentity) {
      setStayedOut(null);
      return;
    }
    let active = true;
    void readIdentity()
      .then((identity) => {
        if (active) setStayedOut(identity.computerProblem ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
    // Again when this computer appears among the machines: it joined.
  }, [signedIn, readIdentity, workspace.localEnvironmentId]);
  if (!connect || offer === null) return null;
  if (signedIn && stayedOut === null) return null;
  const signIn = async (withoutChip: boolean) => {
    setPending(true);
    setFailed(false);
    try {
      if (withoutChip) {
        await bridge?.setHubLaunchConfig({ accountKeysWithoutChip: true });
        setOffer("sign-in");
      }
      const state = await connect();
      setFailed(state.status === "unavailable");
      setStayedOut(state.computerProblem ?? null);
      if (state.status === "ready" && bridge) {
        await relaunchIfHubRestartRequired({ bridge, guardRelaunch });
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  if (signedIn && stayedOut !== null) {
    const join = presentComputerJoin({
      identity: { status: "ready", computerProblem: stayedOut },
      automaticNativeSetupWaiting: false,
    });
    return (
      <div className="mt-6 space-y-3">
        <p role="status" className="text-sm text-muted-foreground">
          {t(`join.problem.${stayedOut}`)}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button disabled={pending} onClick={() => void signIn(false)}>
            {pending ? t("join.adding") : t(`join.action.${join.action}`)}
          </Button>
          <Button
            variant="ghost"
            onClick={() => useSettingsDialogStore.getState().openSettings("account")}
          >
            Account settings
          </Button>
        </div>
        {relaunchGuardDialog}
      </div>
    );
  }

  return (
    <div className="mt-6 space-y-3">
      <p className="text-sm text-muted-foreground">
        Sign in to bring your machines together. Ryco adds this computer automatically.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          disabled={pending}
          onClick={() => (offer === "ask-first" ? setAsking(true) : void signIn(false))}
        >
          {pending ? "Opening sign-in…" : "Connect Ryco account"}
        </Button>
        <Button
          variant="ghost"
          onClick={() => useSettingsDialogStore.getState().openSettings("account")}
        >
          Account settings
        </Button>
      </div>
      {failed ? (
        <p role="status" className="text-sm text-destructive">
          Account setup is temporarily unavailable. Retry or open Account settings for details.
        </p>
      ) : null}
      <WithoutChipSignInDialog
        open={asking}
        onOpenChange={setAsking}
        onContinue={() => void signIn(true)}
      />
      {relaunchGuardDialog}
    </div>
  );
}
