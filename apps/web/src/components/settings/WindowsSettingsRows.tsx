import { settingsWindowsMessages } from "@ryco/client-runtime/i18n/messages/settingsWindows";
import type {
  DesktopHostedIdentityMissing,
  DesktopHostedIdentityWithoutChip,
  DesktopWindowsFirewallAnswer,
} from "@ryco/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useTranslation } from "../../i18n";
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
import { SettingsRow } from "./settingsLayout";
import { WithoutChipSignInDialog } from "./WithoutChipSignInDialog";

const PRESENTATION = {
  open: { text: "firewall.open", status: "firewall.status.open", dot: "bg-success" },
  closed: { text: "firewall.closed", status: "firewall.status.closed", dot: "bg-warning" },
  "public-network": {
    text: "firewall.publicNetwork",
    status: "firewall.status.publicNetwork",
    dot: "bg-warning",
  },
  managed: { text: "firewall.managed", status: "firewall.status.managed", dot: "bg-warning" },
  unknown: {
    text: "firewall.unknown",
    status: "firewall.status.unknown",
    dot: "bg-muted-foreground/40",
  },
} as const;

/**
 * Whether Windows Firewall lets the account's other devices reach this PC
 * (docs/environment-routes.md, "Windows Firewall"). Nothing on other systems.
 */
export function WindowsFirewallRow() {
  const t = useTranslation(settingsWindowsMessages);
  const firewall = window.desktopBridge?.windowsFirewall;
  const [answer, setAnswer] = useState<DesktopWindowsFirewallAnswer | null>(null);
  const [notice, setNotice] = useState<"declined" | "failed" | null>(null);
  const [allowing, setAllowing] = useState(false);
  const mounted = useRef(true);

  const read = useCallback(async () => {
    if (!firewall) return;
    const state = await firewall.state().catch(() => "unknown" as const);
    if (mounted.current) setAnswer(state);
  }, [firewall]);
  useEffect(() => {
    mounted.current = true;
    const onFocus = () => void read();
    void read();
    // The person comes back from Windows' settings, where they changed it.
    window.addEventListener("focus", onFocus);
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [read]);

  if (!firewall || answer === null) return null;
  const allow = async () => {
    setAllowing(true);
    setNotice(null);
    const next = await firewall.allow().catch(() => "unknown" as const);
    if (!mounted.current) return;
    setAllowing(false);
    if (next === "declined" || next === "closed") {
      setNotice(next === "declined" ? "declined" : "failed");
    } else {
      setAnswer(next);
    }
  };
  // `declined` is an answer to the press, never a state.
  const state = answer === "declined" ? "unknown" : answer;
  const { text, status, dot } = PRESENTATION[state];
  return (
    <SettingsRow
      title={t("firewall.title")}
      description={
        <>
          {t(text)}
          {state === "closed" ? <span className="block">{t("firewall.closedHint")}</span> : null}
        </>
      }
      status={
        <>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${dot}`} />
            {t(status)}
          </span>
          {notice === null ? null : (
            <span role="alert" className="block text-destructive">
              {t(notice === "declined" ? "firewall.declined" : "firewall.failed")}
            </span>
          )}
        </>
      }
      control={
        state === "closed" ? (
          <Button size="xs" disabled={allowing} onClick={() => void allow()}>
            {t(allowing ? "firewall.allowing" : "firewall.allow")}
          </Button>
        ) : state === "public-network" ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void firewall.openNetworkSettings().catch(() => undefined)}
          >
            {t("firewall.openNetworkSettings")}
          </Button>
        ) : state === "unknown" ? (
          <Button size="xs" variant="outline" onClick={() => void read()}>
            {t("firewall.checkAgain")}
          </Button>
        ) : null
      }
    />
  );
}

/**
 * Signing in on a PC whose Windows offers no security chip, in place of the row
 * that a computer with one has (docs/desktop-hub.md).
 */
export function AccountKeysMissingRow({
  missing,
  pending,
  failed,
  onCheckAgain,
  onSignIn,
}: {
  /** `DesktopHubLaunchConfig.hostedIdentityMissing`. */
  readonly missing: DesktopHostedIdentityMissing | undefined;
  readonly pending: boolean;
  readonly failed: boolean;
  /** Reads the launch configuration again, which asks Windows again. */
  readonly onCheckAgain: () => void;
  /** The person agreed that Windows keeps the keys. */
  readonly onSignIn: () => void;
}) {
  const t = useTranslation(settingsWindowsMessages);
  const [asking, setAsking] = useState(false);
  if (missing === undefined) return null;
  const unknown = missing === "check-failed";
  return (
    <>
      <SettingsRow
        title={t("accountKeys.title")}
        description={t(unknown ? "accountKeys.checkFailed" : "accountKeys.noTpm")}
        status={
          failed ? (
            <span role="alert" className="text-destructive">
              {t("accountKeys.failed")}
            </span>
          ) : null
        }
        control={
          unknown ? (
            <Button size="xs" variant="outline" onClick={onCheckAgain}>
              {t("accountKeys.checkAgain")}
            </Button>
          ) : (
            <Button size="xs" disabled={pending} onClick={() => setAsking(true)}>
              {t(pending ? "accountKeys.signingIn" : "accountKeys.signIn")}
            </Button>
          )
        }
      />
      <WithoutChipSignInDialog open={asking} onOpenChange={setAsking} onContinue={onSignIn} />
    </>
  );
}

/** What the person allowed, and the way back: to nothing kept, or to a chip that turned up. */
export function WithoutChipRow({
  state,
  onEnd,
}: {
  /** `DesktopHubLaunchConfig.hostedIdentityWithoutChip`. */
  readonly state: DesktopHostedIdentityWithoutChip | undefined;
  /** Signs out, deletes the keys and relaunches. Rejects when nothing was deleted. */
  readonly onEnd: () => Promise<void>;
}) {
  const t = useTranslation(settingsWindowsMessages);
  const [confirming, setConfirming] = useState(false);
  const [ending, setEnding] = useState(false);
  const [failed, setFailed] = useState(false);
  if (state === undefined) return null;
  const chip = state === "chip-available";
  const label = t(chip ? "withoutChip.useChip" : "withoutChip.end");
  const end = async () => {
    setEnding(true);
    setFailed(false);
    await onEnd().catch(() => setFailed(true));
    setEnding(false);
    setConfirming(false);
  };
  return (
    <>
      <SettingsRow
        title={t("withoutChip.row")}
        description={t(chip ? "withoutChip.chipAvailable" : "withoutChip.rowDescription")}
        status={
          failed ? (
            <span role="alert" className="text-destructive">
              {t("withoutChip.endFailed")}
            </span>
          ) : null
        }
        control={
          <Button
            size="xs"
            variant={chip ? "default" : "outline"}
            onClick={() => setConfirming(true)}
          >
            {label}
          </Button>
        }
      />
      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!ending) setConfirming(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("withoutChip.endTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("withoutChip.endBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("withoutChip.cancel")}
            </AlertDialogClose>
            <Button disabled={ending} onClick={() => void end()}>
              {label}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
