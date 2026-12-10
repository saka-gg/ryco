import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsUpdatesMessages } from "@ryco/client-runtime/i18n/messages/settingsUpdates";
import type { DesktopNightlyState } from "@ryco/contracts";
import { useCallback, useEffect, useState } from "react";

import { desktopInvokeErrorMessage } from "~/lib/desktopInvokeError";
import { useTranslation } from "../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../i18n/formatters";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { confirmAction } from "../../confirmAction";

/** The app's name, the same in every language. */
const NIGHTLY_APP_NAME = "Ryco Nightly";

/** Stands for the failed check in `error`, so it shows in the language showing then. */
const CHECK_FAILED = "check-failed";

function describe(
  state: DesktopNightlyState,
  t: Translator<typeof settingsUpdatesMessages.source>,
  formatters: LocaleFormatters,
): string {
  if (state.flavor === "nightly") {
    const imported = state.lastImport;
    if (imported === null) return t("nightly.isNightly");
    if (imported.ok) {
      return t("nightly.copied", { date: formatters.date(imported.completedAt, "dateTime") });
    }
    return imported.error
      ? t("nightly.copyFailed", { error: imported.error })
      : t("nightly.copyFailedUnknown");
  }
  if (!state.otherAppInstalled) return t("nightly.notInstalled");
  return state.nightlyRunning ? t("nightly.running") : t("nightly.installed");
}

/** Ryco Nightly from Ryco (install, open, copy), and the way back from Ryco Nightly. */
export function NightlyAppSettings({ scope }: { readonly scope: string }) {
  const t = useTranslation(settingsUpdatesMessages);
  const formatters = useLocaleFormatters();
  const api = window.desktopBridge?.nightly;
  const [state, setState] = useState<DesktopNightlyState | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    if (!api) return;
    void api
      .getState()
      .then((next) => {
        setState(next);
        setError((current) => (current === CHECK_FAILED ? null : current));
      })
      .catch(() => setError(CHECK_FAILED));
  }, [api]);
  useEffect(refresh, [refresh]);
  // Quitting or opening the other app happens outside this window: look again on return.
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  if (!api) return null;
  const errorText = error === CHECK_FAILED ? t("nightly.checkFailed") : error;
  if (state === null) {
    return errorText ? (
      <SettingsRow
        title={NIGHTLY_APP_NAME}
        scope={scope}
        description={t("nightly.description")}
        status={<span role="alert">{errorText}</span>}
      />
    ) : null;
  }

  const run = (action: () => Promise<void>) => {
    setPending(true);
    setError(null);
    void action()
      .catch((cause: unknown) =>
        setError(desktopInvokeErrorMessage(cause, t("nightly.actionFailed"))),
      )
      .finally(() => {
        setPending(false);
        refresh();
      });
  };
  const openExternal = () => void window.desktopBridge?.openExternal(state.releasesUrl);

  const control =
    state.flavor === "nightly" ? (
      state.otherAppInstalled ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(api.switchBack)}>
          {t("nightly.switchBack")}
        </Button>
      ) : (
        <span className="text-xs text-muted-foreground">{t("nightly.stableMissing")}</span>
      )
    ) : !state.otherAppInstalled ? (
      <Button size="sm" variant="outline" onClick={openExternal}>
        {t("nightly.get")}
      </Button>
    ) : (
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => run(() => api.open({ copyData: false }))}
        >
          {t("nightly.open")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={pending || state.nightlyRunning}
          onClick={async () => {
            if (!(await confirmAction(t("nightly.copyConfirmation")).catch(() => false))) return;
            run(() => api.open({ copyData: true }));
          }}
        >
          {t("nightly.copyAndOpen")}
        </Button>
      </div>
    );

  return (
    <SettingsRow
      title={NIGHTLY_APP_NAME}
      scope={scope}
      description={describe(state, t, formatters)}
      status={errorText ? <span role="alert">{errorText}</span> : undefined}
      control={control}
    />
  );
}
