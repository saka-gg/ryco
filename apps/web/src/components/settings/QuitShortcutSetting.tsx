import { useAppPreferencesLabel } from "../../deviceName";
import { useEffect, useState } from "react";
import type { DesktopQuitShortcutMode } from "@ryco/contracts";
import { SettingsRow } from "./settingsLayout";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { settingsKeyboardMessages } from "@ryco/client-runtime/i18n/messages/settingsKeyboard";
import { useTranslation } from "../../i18n";

const MODES = [
  "press-twice",
  "hold",
  "immediately",
] as const satisfies ReadonlyArray<DesktopQuitShortcutMode>;

export function QuitShortcutSetting() {
  const t = useTranslation(settingsKeyboardMessages);
  const appLabel = useAppPreferencesLabel();
  const api = window.desktopBridge?.quitShortcut;
  const [mode, setMode] = useState<DesktopQuitShortcutMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void api
      ?.getMode()
      .then((value) => {
        if (live) setMode(value);
      })
      .catch(() => {
        if (live) setError(t("quit.loadFailed"));
      });
    return () => {
      live = false;
    };
  }, [api, t]);
  if (!api) return null;
  return (
    <SettingsRow
      title={t("quit.title")}
      scope={appLabel}
      description={t("quit.description")}
      status={error ? <span role="alert">{error}</span> : undefined}
      control={
        <Select
          value={mode}
          disabled={mode === null || saving}
          onValueChange={(value) => {
            if (value !== "press-twice" && value !== "hold" && value !== "immediately") return;
            setSaving(true);
            setError(null);
            void api
              .setMode(value)
              .then(() => setMode(value))
              .catch(() => setError(t("quit.saveFailed")))
              .finally(() => setSaving(false));
          }}
        >
          <SelectTrigger size="sm" aria-label={t("quit.title")} className="w-full sm:w-44">
            <SelectValue>{mode ? t(`quit.${mode}`) : t("quit.loading")}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {MODES.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`quit.${value}`)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
