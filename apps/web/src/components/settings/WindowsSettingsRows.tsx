import { settingsWindowsMessages } from "@ryco/client-runtime/i18n/messages/settingsWindows";
import type { DesktopHostedIdentityMissing, DesktopWindowsFirewallAnswer } from "@ryco/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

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

/** Why this PC cannot sign in to an account, in place of the row that would (docs/desktop-hub.md). */
export function AccountKeysMissingRow({
  missing,
  onCheckAgain,
}: {
  /** `DesktopHubLaunchConfig.hostedIdentityMissing`. */
  readonly missing: DesktopHostedIdentityMissing | undefined;
  /** Reads the launch configuration again, which asks Windows again. */
  readonly onCheckAgain: () => void;
}) {
  const t = useTranslation(settingsWindowsMessages);
  if (missing === undefined) return null;
  return (
    <SettingsRow
      title={t("accountKeys.title")}
      description={t(missing === "no-tpm" ? "accountKeys.noTpm" : "accountKeys.checkFailed")}
      control={
        missing === "check-failed" ? (
          <Button size="xs" variant="outline" onClick={onCheckAgain}>
            {t("accountKeys.checkAgain")}
          </Button>
        ) : null
      }
    />
  );
}
