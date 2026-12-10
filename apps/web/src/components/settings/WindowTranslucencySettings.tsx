import { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";
import { useEffect, useState } from "react";

import {
  APPEARANCE_PREFERENCES_CHANGE_EVENT,
  WINDOW_TRANSLUCENCY_BLUR_STRENGTH_MAX,
  WINDOW_TRANSLUCENCY_BLUR_STRENGTH_MIN,
  WINDOW_TRANSLUCENCY_OPACITY_MAX,
  WINDOW_TRANSLUCENCY_OPACITY_MIN,
  hasAppearancePreferenceOverride,
  isSurfaceTransparencyReducedBySystem,
  type AppearancePreferenceKey,
  type AppearancePreferences,
} from "../../themes/appearancePreferences";
import {
  WINDOW_MATERIAL_CHANGE_EVENT,
  isDesktopBlurUnavailable,
} from "../../themes/windowTranslucency";
import { useTranslation } from "../../i18n";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

/**
 * The translucent window controls (macOS desktop): on/off, sidebar-only, the
 * glass coat's opacity and the desktop blur radius. Rendered inside the
 * Appearance → Interface section only where the host supports it.
 */
export function WindowTranslucencySettings({
  preferences,
  onChange,
  onReset,
}: {
  readonly preferences: AppearancePreferences;
  readonly onChange: (key: AppearancePreferenceKey, value: string) => void;
  readonly onReset: (key: AppearancePreferenceKey) => void;
}) {
  const t = useTranslation(settingsComputerUseMessages);
  const [reducedBySystem, setReducedBySystem] = useState(isSurfaceTransparencyReducedBySystem);
  const [blurUnavailable, setBlurUnavailable] = useState(isDesktopBlurUnavailable);
  useEffect(() => {
    const syncReduced = () => setReducedBySystem(isSurfaceTransparencyReducedBySystem());
    const syncBlur = () => setBlurUnavailable(isDesktopBlurUnavailable());
    window.addEventListener(APPEARANCE_PREFERENCES_CHANGE_EVENT, syncReduced);
    window.addEventListener(WINDOW_MATERIAL_CHANGE_EVENT, syncBlur);
    return () => {
      window.removeEventListener(APPEARANCE_PREFERENCES_CHANGE_EVENT, syncReduced);
      window.removeEventListener(WINDOW_MATERIAL_CHANGE_EVENT, syncBlur);
    };
  }, []);

  const scope = preferences.windowTranslucency;
  const enabled = scope === "window" || scope === "sidebar";
  const resetFor = (key: AppearancePreferenceKey, label: string) =>
    hasAppearancePreferenceOverride(key) ? (
      <SettingResetButton label={label} onClick={() => onReset(key)} />
    ) : null;

  return (
    <>
      <SettingsRow
        title={t("translucency.window.title")}
        description={
          reducedBySystem
            ? t("translucency.window.reducedBySystem")
            : t("translucency.window.description")
        }
        resetAction={resetFor("windowTranslucency", t("translucency.window.resetName"))}
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) =>
              onChange("windowTranslucency", checked ? "window" : "off")
            }
            aria-label={t("translucency.window.title")}
          />
        }
      />
      {enabled ? (
        <>
          <SettingsRow
            title={t("translucency.sidebar.title")}
            description={t("translucency.sidebar.description")}
            control={
              <Switch
                checked={scope === "sidebar"}
                onCheckedChange={(checked) =>
                  onChange("windowTranslucency", checked ? "sidebar" : "window")
                }
                aria-label={t("translucency.sidebar.label")}
              />
            }
          />
          <WindowGlassRangeRow
            title={t("translucency.opacity.title")}
            description={t("translucency.opacity.description")}
            ariaLabel={t("translucency.opacity.label")}
            min={WINDOW_TRANSLUCENCY_OPACITY_MIN}
            max={WINDOW_TRANSLUCENCY_OPACITY_MAX}
            suffix="%"
            value={Number(preferences.windowTranslucencyOpacity)}
            onChange={(value) => onChange("windowTranslucencyOpacity", String(value))}
            resetAction={resetFor("windowTranslucencyOpacity", t("translucency.opacity.resetName"))}
          />
          <WindowGlassRangeRow
            title={t("translucency.blur.title")}
            description={
              blurUnavailable
                ? t("translucency.blur.unavailable")
                : t("translucency.blur.description")
            }
            ariaLabel={t("translucency.blur.label")}
            min={WINDOW_TRANSLUCENCY_BLUR_STRENGTH_MIN}
            max={WINDOW_TRANSLUCENCY_BLUR_STRENGTH_MAX}
            suffix="%"
            value={Number(preferences.windowTranslucencyBlurStrength)}
            onChange={(value) => onChange("windowTranslucencyBlurStrength", String(value))}
            resetAction={resetFor(
              "windowTranslucencyBlurStrength",
              t("translucency.blur.resetName"),
            )}
          />
        </>
      ) : null}
    </>
  );
}

function WindowGlassRangeRow({
  title,
  description,
  ariaLabel,
  min,
  max,
  suffix,
  value,
  onChange,
  resetAction,
}: {
  readonly title: string;
  readonly description: string;
  readonly ariaLabel: string;
  readonly min: number;
  readonly max: number;
  readonly suffix: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly resetAction: React.ReactNode;
}) {
  return (
    <SettingsRow
      title={title}
      description={description}
      resetAction={resetAction}
      control={
        <span className="min-w-12 text-right text-xs font-medium tabular-nums text-foreground">
          {value}
          {suffix}
        </span>
      }
    >
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        aria-label={ariaLabel}
        className="settings-range h-7.5 w-full cursor-pointer"
      />
    </SettingsRow>
  );
}
