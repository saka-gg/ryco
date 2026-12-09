import { settingsAppearanceMessages } from "@ryco/client-runtime/i18n/messages/settingsAppearance";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import {
  EllipsisIcon,
  ClipboardCopyIcon,
  CopyIcon,
  DownloadIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import {
  type ChangeEvent,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { usePresentationTier } from "../../hooks/usePresentationTier";
import { type Translator, useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { COLOR_MODE_OPTIONS, useTheme } from "../../hooks/useTheme";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { cn } from "../../lib/utils";
import {
  APPEARANCE_CONTRAST_DEFAULT,
  APPEARANCE_CONTRAST_OPTIONS,
  APPEARANCE_PREFERENCES_STORAGE_KEY,
  FONT_FAMILY_MONO_OPTIONS,
  FONT_FAMILY_SANS_OPTIONS,
  FONT_SIZE_OPTIONS,
  PRIMARY_COLOR_OPTIONS,
  applyAppearancePreferencesToDocument,
  getAppearancePreferences,
  hasAppearancePreferenceOverride,
  resetAppearancePreference,
  setAppearancePreference,
  type AppearancePreferenceKey,
  type AppearancePreferenceOption,
} from "../../themes/appearancePreferences";
import {
  addCustomTheme,
  applyThemeToDocument,
  deleteCustomTheme,
  duplicateTheme,
  findTheme,
  generateCustomThemeId,
  getActiveThemePair,
  getAllThemes,
  themeEditSlot,
  themePickSlot,
  type ThemePickSlot,
  isBuiltInThemeId,
  updateCustomTheme,
} from "../../themes/registry";
import { copyThemeToClipboard, downloadTheme, importThemesFromFiles } from "../../themes/transport";
import { isWindowTranslucencySupported } from "../../themes/windowTranslucency";
import type { ThemeDefinition } from "../../themes/types";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ColorPicker } from "../ui/color-picker";
import {
  SettingResetButton,
  SettingsCard,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { ChatBackgroundSetting } from "./ChatBackgroundSetting";
import { ChatWidthSetting } from "./ChatWidthSetting";
import { OpenChatTabsSetting } from "./OpenChatTabsSetting";
import { DiffAppearanceSettings } from "./DiffAppearanceSettings";
import { WindowTranslucencySettings } from "./WindowTranslucencySettings";
import { ThemePreview } from "./ThemePreview";
import { ThemeEditor } from "./ThemeEditor";
import { TimeFormatSetting } from "./TimeFormatSetting";
import { LanguageSetting } from "./LanguageSetting";
import { AppIconSettings } from "./AppIconSettings";
import {
  APPEARANCE_TILE_CLASS,
  APPEARANCE_TILE_IDLE_CLASS,
  APPEARANCE_TILE_SELECTED_CLASS,
} from "./appearanceTiles";
import { errorMessage } from "~/lib/errorMessage";

export function AppearanceSettingsPanel({
  surface = "phone",
}: {
  /**
   * Which product is showing this panel.
   *
   * `settings` is the settings page, which shows diff style under Git & pull
   * requests and open chat tabs under Chat & composer, and the time format
   * here. `phone` is the frozen phone tier's Appearance as it shipped. `hub` is
   * the account site's subset of browser-local appearance controls. Every
   * surface persists on this client only; no appearance preference is a remote
   * node setting.
   */
  readonly surface?: "settings" | "phone" | "hub";
} = {}) {
  // Uncompiled on purpose: this panel reads theme and appearance state from
  // module storage during render (`getAllThemes()`,
  // `hasAppearancePreferenceOverride()`). Compiled, those reads are cached on
  // inputs that never change, and the interface font reset button never
  // appears. Babel's React Compiler never compiled it either.
  "use no memo";
  const t = useTranslation(settingsAppearanceMessages);
  const isHub = surface === "hub";
  const isSettingsPage = surface === "settings";
  // The frozen phone tier keeps the comfortable chat width, so it does not offer the setting.
  const isPhoneTier = usePresentationTier() === "phone";
  const {
    theme,
    setTheme,
    resolvedTheme,
    activeThemeId,
    darkThemeId,
    setDarkTheme,
    shownThemeId,
    pickTheme,
    setThemeInSlot,
  } = useTheme();
  const darkPaletteId = darkThemeId ?? activeThemeId;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ThemeDefinition | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [appearancePreferences, setAppearancePreferencesState] = useState(() =>
    getAppearancePreferences(),
  );
  const [refreshTick, setRefreshTick] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const formatters = useLocaleFormatters();

  const themes = getAllThemes();
  const editing = useMemo(() => {
    void refreshTick;
    return editingId !== null && draft !== null ? { source: findTheme(editingId), draft } : null;
  }, [draft, editingId, refreshTick]);
  const pendingDeleteTheme = pendingDeleteId ? findTheme(pendingDeleteId) : null;

  const refresh = useCallback(() => setRefreshTick((tick) => tick + 1), []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== APPEARANCE_PREFERENCES_STORAGE_KEY) return;
      setAppearancePreferencesState(getAppearancePreferences());
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const handleAppearancePreferenceChange = useCallback(
    (key: AppearancePreferenceKey, value: string) => {
      setAppearancePreference(key, value);
      applyAppearancePreferencesToDocument();
      setAppearancePreferencesState(getAppearancePreferences());
    },
    [],
  );

  const handleAppearancePreferenceReset = useCallback((key: AppearancePreferenceKey) => {
    resetAppearancePreference(key);
    applyAppearancePreferencesToDocument();
    setAppearancePreferencesState(getAppearancePreferences());
  }, []);

  const handlePrimaryColorReset = useCallback(() => {
    resetAppearancePreference("primaryColorMode");
    resetAppearancePreference("primaryColor");
    applyAppearancePreferencesToDocument();
    setAppearancePreferencesState(getAppearancePreferences());
  }, []);

  const handlePrimaryColorModeChange = useCallback((custom: boolean) => {
    setAppearancePreference("primaryColorMode", custom ? "custom" : "theme");
    applyAppearancePreferencesToDocument();
    setAppearancePreferencesState(getAppearancePreferences());
  }, []);

  const handlePrimaryColorChange = useCallback((value: string) => {
    setAppearancePreference("primaryColor", value);
    setAppearancePreference("primaryColorMode", "custom");
    applyAppearancePreferencesToDocument();
    setAppearancePreferencesState(getAppearancePreferences());
  }, []);

  // The pick the theme being edited stands in: its copy and its live preview replace that pick
  // only, so editing dark mode's palette never replaces light mode's.
  const [editSlot, setEditSlot] = useState<ThemePickSlot>("both");
  const beginEditing = useCallback(
    (theme: ThemeDefinition, slot: ThemePickSlot) => {
      setThemeInSlot(slot, theme.id);
      setEditSlot(slot);
      setEditingId(theme.id);
      setDraft(theme);
    },
    [setThemeInSlot],
  );

  const startEditing = useCallback(
    (target: ThemeDefinition) => {
      const slot = themeEditSlot(target.id, { resolvedTheme, activeThemeId, darkThemeId });
      if (isBuiltInThemeId(target.id)) {
        const copy = duplicateTheme(target);
        addCustomTheme(copy);
        beginEditing(copy, slot);
        refresh();
        return;
      }
      beginEditing(target, slot);
    },
    [beginEditing, refresh, resolvedTheme, activeThemeId, darkThemeId],
  );

  const handleDuplicate = useCallback(
    (target: ThemeDefinition) => {
      const copy = duplicateTheme(target);
      addCustomTheme(copy);
      // A copy of a pick takes that pick's place; a copy of another theme, the mode on screen's.
      beginEditing(copy, themeEditSlot(target.id, { resolvedTheme, activeThemeId, darkThemeId }));
      refresh();
    },
    [beginEditing, refresh, resolvedTheme, activeThemeId, darkThemeId],
  );

  const handleAddNew = useCallback(() => {
    const fresh: ThemeDefinition = {
      id: generateCustomThemeId("new"),
      name: t("palette.newThemeName"),
      builtIn: false,
    };
    addCustomTheme(fresh);
    beginEditing(fresh, themePickSlot({ resolvedTheme, activeThemeId, darkThemeId }));
    refresh();
  }, [beginEditing, refresh, resolvedTheme, activeThemeId, darkThemeId, t]);

  const handleSave = useCallback(() => {
    if (!editing) return;
    updateCustomTheme(editing.source.id, editing.draft);
    if (editing.source.id !== editing.draft.id) {
      setThemeInSlot(editSlot, editing.draft.id);
    } else {
      const pair = getActiveThemePair();
      applyThemeToDocument(pair.light, pair.dark);
    }
    setEditingId(null);
    setDraft(null);
    refresh();
  }, [editSlot, editing, refresh, setThemeInSlot]);

  const handleCancel = useCallback(() => {
    if (editing) {
      // Back to what the document showed: the active theme, and dark mode's own palette.
      const pair = getActiveThemePair();
      applyThemeToDocument(pair.light, pair.dark);
    }
    setEditingId(null);
    setDraft(null);
  }, [editing]);

  const confirmDelete = useCallback(() => {
    if (!pendingDeleteId) return;
    if (editingId === pendingDeleteId) {
      setEditingId(null);
      setDraft(null);
    }
    deleteCustomTheme(pendingDeleteId);
    setPendingDeleteId(null);
    refresh();
  }, [editingId, pendingDeleteId, refresh]);

  const handleExport = useCallback(
    (target: ThemeDefinition) => {
      try {
        downloadTheme(target);
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("toast.exportFailed"),
          description: errorMessage(error, t("toast.downloadFailed")),
        });
      }
    },
    [t],
  );

  const handleCopyJson = useCallback(
    async (target: ThemeDefinition) => {
      try {
        await copyThemeToClipboard(target);
        toastManager.add({
          type: "success",
          title: t("toast.copied"),
          description: t("toast.copiedDescription", { theme: target.name }),
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("toast.copyFailed"),
          description: errorMessage(error, t("toast.clipboardFailed")),
        });
      }
    },
    [t],
  );

  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleImportChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (files.length === 0) return;
      try {
        // The pick for the mode on screen applies it (`themePickSlot`).
        const { imported, notices } = await importThemesFromFiles(files, { collision: "rename" });
        const last = imported.at(-1);
        if (!last) return;
        pickTheme(last.theme.id);
        refresh();
        const renamed = imported.filter((result) => result.action === "renamed");
        toastManager.add({
          type: "success",
          title:
            imported.length === 1
              ? t("toast.importedOne", { theme: last.theme.name })
              : t("toast.importedMany", { count: imported.length }),
          description: [
            imported.length === 1
              ? t("toast.importedOneDescription")
              : t("toast.importedActive", { theme: last.theme.name }),
            ...(renamed.length > 0
              ? [
                  t("toast.importRenamed", {
                    themes: formatters.list(renamed.map((result) => `“${result.theme.id}”`)),
                  }),
                ]
              : []),
            // The importer's notices stay in English until the theme transport is converted.
            ...notices,
          ].join(" "),
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("toast.importFailed"),
          description: errorMessage(error, t("toast.invalidFile")),
        });
      }
    },
    [formatters, pickTheme, refresh, t],
  );

  const sansOptions = localizeFontOptions(FONT_FAMILY_SANS_OPTIONS, t);
  const monoOptions = localizeFontOptions(FONT_FAMILY_MONO_OPTIONS, t);
  const textSizeOptions = FONT_SIZE_OPTIONS.map((option) => ({
    value: option.value,
    label: t(`textSize.${option.value}`),
    description: option.description,
  }));
  const contrastOptions = APPEARANCE_CONTRAST_OPTIONS.map((option) => {
    const percent = Number(option.value);
    return {
      value: option.value,
      label: formatters.percent(percent / 100),
      description: t(
        percent === APPEARANCE_CONTRAST_DEFAULT
          ? "contrast.default"
          : percent < APPEARANCE_CONTRAST_DEFAULT
            ? "contrast.softer"
            : "contrast.stronger",
      ),
    };
  });

  return (
    <SettingsPageContainer>
      <SettingsSection id="settings-color-mode" title={t("colorMode.title")} bare>
        <div className="grid grid-cols-3 gap-3" role="group" aria-label={t("colorMode.title")}>
          {COLOR_MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={theme === option.value}
              onClick={() => setTheme(option.value)}
              className={cn(
                APPEARANCE_TILE_CLASS,
                "p-1.5",
                theme === option.value
                  ? APPEARANCE_TILE_SELECTED_CLASS
                  : APPEARANCE_TILE_IDLE_CLASS,
              )}
            >
              <div className="relative overflow-hidden rounded-[min(var(--radius-lg),0.625rem)]">
                <ThemePreview
                  compact
                  theme={findTheme(option.value === "dark" ? darkPaletteId : activeThemeId)}
                  variant={option.value === "dark" ? "dark" : "light"}
                />
                {option.value === "system" && (
                  <div className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
                    <ThemePreview compact theme={findTheme(darkPaletteId)} variant="dark" />
                  </div>
                )}
              </div>
              <span className="block px-1.5 pt-2 pb-1 text-[13px] font-medium text-foreground">
                {t(`colorMode.${option.value}`)}
              </span>
            </button>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection
        id="settings-theme-palette"
        title={t("palette.title")}
        bare
        headerAction={
          <div className="flex items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".json,.jsonc,application/json"
              className="sr-only"
              onChange={handleImportChange}
              aria-hidden
              tabIndex={-1}
            />
            <Button
              size="xs"
              variant="ghost"
              onClick={handleAddNew}
              aria-label={t("palette.newLabel")}
              title={t("palette.newLabel")}
              className="text-muted-foreground"
            >
              <PlusIcon className="size-3.5" />
              {t("palette.new")}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={handleImportClick}
              aria-label={t("palette.importLabel")}
              title={t("palette.importHint")}
              className="text-muted-foreground"
            >
              <UploadIcon className="size-3.5" />
              {t("palette.import")}
            </Button>
          </div>
        }
      >
        <div
          role="radiogroup"
          aria-label={t("palette.title")}
          className="grid gap-3 sm:grid-cols-2"
        >
          {themes.map((entry) => {
            // The grid picks for the mode on screen, so a choice always shows.
            const isActive = entry.id === shownThemeId;
            const isEditing = editingId === entry.id;
            return (
              <Fragment key={entry.id}>
                <div
                  role="radio"
                  aria-checked={isActive}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => pickTheme(entry.id)}
                  onKeyDown={(event) => {
                    const direction =
                      event.key === "ArrowRight" || event.key === "ArrowDown"
                        ? 1
                        : event.key === "ArrowLeft" || event.key === "ArrowUp"
                          ? -1
                          : 0;
                    if (direction) {
                      event.preventDefault();
                      const index = themes.findIndex((theme) => theme.id === entry.id);
                      const next = (index + direction + themes.length) % themes.length;
                      pickTheme(themes[next]!.id);
                      const radios =
                        event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
                          '[role="radio"]',
                        );
                      radios?.item(next).focus();
                    }
                    if (event.key === " " || event.key === "Enter") {
                      event.preventDefault();
                      pickTheme(entry.id);
                    }
                  }}
                  className={cn(
                    APPEARANCE_TILE_CLASS,
                    "flex cursor-pointer flex-col gap-2.5 p-2",
                    isActive ? APPEARANCE_TILE_SELECTED_CLASS : APPEARANCE_TILE_IDLE_CLASS,
                  )}
                >
                  <ThemePreview theme={entry} variant={resolvedTheme} />
                  <div className="flex min-w-0 items-center gap-2.5 px-1 pb-0.5">
                    <span
                      aria-hidden
                      className={cn(
                        "relative flex size-4 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                        isActive ? "border-primary" : "border-muted-foreground/40",
                      )}
                    >
                      {isActive ? (
                        <span className="size-2 rounded-full bg-primary" aria-hidden />
                      ) : null}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center gap-2">
                        <span
                          className="truncate text-[13px] font-medium text-foreground"
                          title={entry.name}
                        >
                          {entry.name}
                        </span>
                        <Badge variant="outline" size="sm">
                          {t(entry.builtIn ? "palette.builtIn" : "palette.custom")}
                        </Badge>
                      </span>
                      {entry.description ? (
                        <span
                          className="truncate text-xs text-muted-foreground/80"
                          title={entry.description}
                        >
                          {entry.description}
                        </span>
                      ) : null}
                    </div>
                    <div
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={t("palette.actionsFor", { theme: entry.name })}
                            >
                              <EllipsisIcon className="size-4" />
                            </Button>
                          }
                        />
                        <MenuPopup align="end">
                          {!entry.builtIn && (
                            <MenuItem onClick={() => startEditing(entry)}>
                              <PencilIcon /> {t("palette.edit")}
                            </MenuItem>
                          )}
                          <MenuItem onClick={() => handleDuplicate(entry)}>
                            <CopyIcon /> {t("palette.duplicate")}
                          </MenuItem>
                          <MenuItem onClick={() => handleExport(entry)}>
                            <DownloadIcon /> {t("palette.export")}
                          </MenuItem>
                          <MenuItem onClick={() => void handleCopyJson(entry)}>
                            <ClipboardCopyIcon /> {t("palette.copyJson")}
                          </MenuItem>
                          {!entry.builtIn && (
                            <MenuItem onClick={() => setPendingDeleteId(entry.id)}>
                              <Trash2Icon /> {t("palette.delete")}
                            </MenuItem>
                          )}
                        </MenuPopup>
                      </Menu>
                    </div>
                  </div>
                </div>
                {isEditing && editing ? (
                  <SettingsCard className="settings-panel-enter col-span-full">
                    <ThemeEditor
                      source={editing.source}
                      draft={editing.draft}
                      onDraftChange={(next) => setDraft(next)}
                      onSave={handleSave}
                      onCancel={handleCancel}
                      resolvedVariant={resolvedTheme}
                      slot={editSlot}
                    />
                  </SettingsCard>
                ) : null}
              </Fragment>
            );
          })}
        </div>
        {/* The frozen phone tier keeps one palette (AGENTS.md: the web phone tier is not extended). */}
        {!isPhoneTier && (
          <SettingsRow
            title={t("palette.darkTitle")}
            description={t("palette.darkDescription")}
            control={
              <Select
                value={darkThemeId ?? SAME_AS_LIGHT}
                onValueChange={(value) =>
                  setDarkTheme(value === SAME_AS_LIGHT || value === null ? null : value)
                }
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-48"
                  aria-label={t("palette.darkTitle")}
                >
                  <SelectValue>
                    {darkThemeId === null ? t("palette.sameAsLight") : findTheme(darkThemeId).name}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value={SAME_AS_LIGHT}>
                    {t("palette.sameAsLight")}
                  </SelectItem>
                  {themes.map((entry) => (
                    <SelectItem hideIndicator key={entry.id} value={entry.id}>
                      {entry.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        )}
      </SettingsSection>

      {!isHub && !isSettingsPage && <DiffAppearanceSettings />}
      <SettingsSection title={t("typography.title")}>
        <SettingsRow
          id="settings-interface-font"
          title={t("font.interface")}
          description={t("font.interfaceDescription")}
          resetAction={
            hasAppearancePreferenceOverride("fontFamilySans") ? (
              <SettingResetButton
                label={t("font.interfaceName")}
                onClick={() => handleAppearancePreferenceReset("fontFamilySans")}
              />
            ) : null
          }
          control={
            <FontPreferenceValue
              options={sansOptions}
              value={appearancePreferences.fontFamilySans}
              sample={t("font.interfaceSample")}
            />
          }
        >
          <FontPreferencePicker
            ariaLabel={t("font.interface")}
            settingName={t("font.interfaceName")}
            options={sansOptions}
            value={appearancePreferences.fontFamilySans}
            onChange={(value) => handleAppearancePreferenceChange("fontFamilySans", value)}
          />
        </SettingsRow>
        {isHub ? null : (
          <SettingsRow
            id="settings-code-font"
            title={t("font.code")}
            description={t("font.codeDescription")}
            resetAction={
              hasAppearancePreferenceOverride("fontFamilyMono") ? (
                <SettingResetButton
                  label={t("font.codeName")}
                  onClick={() => handleAppearancePreferenceReset("fontFamilyMono")}
                />
              ) : null
            }
            control={
              <FontPreferenceValue
                options={monoOptions}
                value={appearancePreferences.fontFamilyMono}
                sample="const answer = 42"
              />
            }
          >
            <FontPreferencePicker
              ariaLabel={t("font.code")}
              settingName={t("font.codeName")}
              options={monoOptions}
              value={appearancePreferences.fontFamilyMono}
              onChange={(value) => handleAppearancePreferenceChange("fontFamilyMono", value)}
            />
          </SettingsRow>
        )}
        <SettingsRow
          id="settings-text-size"
          title={t("textSize.title")}
          description={t("textSize.description")}
          resetAction={
            hasAppearancePreferenceOverride("fontSizeBase") ? (
              <SettingResetButton
                label={t("textSize.name")}
                onClick={() => handleAppearancePreferenceReset("fontSizeBase")}
              />
            ) : null
          }
          control={
            <SliderPreferenceValue
              options={textSizeOptions}
              value={appearancePreferences.fontSizeBase}
              preview={
                <span className="flex h-8 min-w-12 items-center justify-center rounded-md border border-border/70 bg-background px-2 font-semibold text-foreground shadow-xs/5">
                  <span style={{ fontSize: appearancePreferences.fontSizeBase }}>Aa</span>
                </span>
              }
            />
          }
        >
          <AppearancePreferenceSlider
            ariaLabel={t("textSize.title")}
            settingName={t("textSize.name")}
            options={textSizeOptions}
            value={appearancePreferences.fontSizeBase}
            onChange={(value) => handleAppearancePreferenceChange("fontSizeBase", value)}
          />
        </SettingsRow>
        <SettingsRow
          id="settings-contrast"
          title={t("contrast.title")}
          description={t("contrast.description")}
          resetAction={
            hasAppearancePreferenceOverride("contrast") ? (
              <SettingResetButton
                label={t("contrast.name")}
                onClick={() => handleAppearancePreferenceReset("contrast")}
              />
            ) : null
          }
          control={
            <SliderPreferenceValue
              options={contrastOptions}
              value={appearancePreferences.contrast}
              preview={
                <span className="flex h-8 min-w-12 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2 shadow-xs/5">
                  <span className="font-semibold text-foreground">Aa</span>
                  <span className="text-muted-foreground">Aa</span>
                </span>
              }
            />
          }
        >
          <AppearancePreferenceSlider
            ariaLabel={t("contrast.title")}
            settingName={t("contrast.name")}
            options={contrastOptions}
            value={appearancePreferences.contrast}
            onChange={(value) => handleAppearancePreferenceChange("contrast", value)}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("interface.title")}>
        {isHub || isPhoneTier ? null : <ChatWidthSetting />}
        {isHub || isPhoneTier ? null : (
          <ChatBackgroundSetting
            value={appearancePreferences.chatBackground}
            onChange={handleAppearancePreferenceChange}
            onReset={handleAppearancePreferenceReset}
          />
        )}
        {isHub || isPhoneTier || isSettingsPage ? null : <OpenChatTabsSetting />}
        {isPhoneTier || surface === "phone" ? null : <LanguageSetting />}
        {isSettingsPage ? <TimeFormatSetting /> : null}
        <SettingsRow
          id="settings-primary-color"
          title={t("primary.title")}
          description={t("primary.description")}
          resetAction={
            hasAppearancePreferenceOverride("primaryColorMode") ||
            hasAppearancePreferenceOverride("primaryColor") ? (
              <SettingResetButton label={t("primary.name")} onClick={handlePrimaryColorReset} />
            ) : null
          }
          control={
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              {t("primary.useTheme")}
              <Switch
                checked={appearancePreferences.primaryColorMode !== "custom"}
                onCheckedChange={(checked) => handlePrimaryColorModeChange(!checked)}
                aria-label={t("primary.useThemeLabel")}
              />
            </label>
          }
        >
          <PrimaryColorPreferencePicker
            mode={appearancePreferences.primaryColorMode}
            value={appearancePreferences.primaryColor}
            onColorChange={handlePrimaryColorChange}
          />
        </SettingsRow>
        {!isHub && isWindowTranslucencySupported() ? (
          <WindowTranslucencySettings
            preferences={appearancePreferences}
            onChange={handleAppearancePreferenceChange}
            onReset={handleAppearancePreferenceReset}
          />
        ) : null}
      </SettingsSection>
      {isSettingsPage ? <AppIconSettings /> : null}

      <AlertDialog
        open={pendingDeleteId !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteId(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("delete.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDeleteTheme
                ? t("delete.description", { theme: pendingDeleteTheme.name })
                : t("delete.descriptionFallback")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("delete.cancel")}
            </AlertDialogClose>
            <Button variant="destructive" onClick={confirmDelete}>
              {t("delete.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}

/** The Dark mode palette choice that keeps the active theme for both modes. */
const SAME_AS_LIGHT = "__same-as-light";

type FontOption =
  | (typeof FONT_FAMILY_SANS_OPTIONS)[number]
  | (typeof FONT_FAMILY_MONO_OPTIONS)[number];

/** Font names stay as they are; their one-word character tags are translated. */
function localizeFontOptions(
  options: ReadonlyArray<FontOption>,
  t: Translator<typeof settingsAppearanceMessages.source>,
): ReadonlyArray<AppearancePreferenceOption> {
  return options.map((option) => ({
    value: option.value,
    label: option.label,
    description: t(`fontTag.${option.description}`),
  }));
}

const PREFERENCE_TILE_CLASS =
  "min-h-12 min-w-0 rounded-[min(var(--radius-md),0.5rem)] border px-2.5 py-1.5 text-left outline-none transition-[background-color,border-color,color,box-shadow] duration-(--app-motion-duration-chip) focus-visible:ring-2 focus-visible:ring-ring";
const PREFERENCE_TILE_SELECTED_CLASS =
  "border-primary/70 bg-primary/8 text-foreground shadow-[0_0_0_1px_var(--color-primary)]";
const PREFERENCE_TILE_IDLE_CLASS =
  "border-border/70 text-muted-foreground hover:border-foreground/25 hover:bg-muted/45 hover:text-foreground";

/** The current value of a preference, shown in its row's control slot. */
function PreferenceValue({
  label,
  description,
  preview,
}: {
  label: ReactNode;
  description?: ReactNode;
  preview?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span className="min-w-0 text-right">
        <span className="block truncate text-xs font-medium text-foreground">{label}</span>
        {description ? (
          <span className="block truncate text-[11px] text-muted-foreground">{description}</span>
        ) : null}
      </span>
      {preview}
    </span>
  );
}

function FontPreferenceValue({
  options,
  value,
  sample,
}: {
  options: ReadonlyArray<AppearancePreferenceOption>;
  value: string;
  sample: string;
}) {
  const t = useTranslation(settingsAppearanceMessages);
  const current = options.find((option) => option.value === value);
  return (
    <PreferenceValue
      label={current?.label ?? t("font.custom")}
      preview={
        <span
          className="flex h-8 max-w-40 min-w-24 items-center truncate rounded-[min(var(--radius-md),0.5rem)] border border-border/70 bg-background px-2.5 text-xs text-foreground"
          style={{ fontFamily: value }}
          title={sample}
        >
          {sample}
        </span>
      }
    />
  );
}

function FontPreferencePicker({
  ariaLabel,
  settingName,
  options,
  value,
  onChange,
}: {
  ariaLabel: string;
  /** The setting's name as it reads inside a sentence ("interface font"). */
  settingName: string;
  options: ReadonlyArray<AppearancePreferenceOption>;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslation(settingsAppearanceMessages);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  return (
    <div className="w-full">
      <div
        role="radiogroup"
        aria-label={ariaLabel}
        className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4"
      >
        {options.map((option, index) => {
          const selected = index === selectedIndex;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={t("font.use", { font: option.label, setting: settingName })}
              title={`${option.label} (${option.description})`}
              onClick={() => onChange(option.value)}
              className={cn(
                PREFERENCE_TILE_CLASS,
                selected ? PREFERENCE_TILE_SELECTED_CLASS : PREFERENCE_TILE_IDLE_CLASS,
              )}
            >
              <span
                className="block truncate text-[12px] font-semibold leading-4"
                style={{ fontFamily: option.value }}
              >
                {option.label}
              </span>
              <span className="block truncate text-[10px] leading-3 opacity-75">
                {option.description}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PrimaryColorPreferencePicker({
  mode,
  value,
  onColorChange,
}: {
  mode: string;
  value: string;
  onColorChange: (value: string) => void;
}) {
  const t = useTranslation(settingsAppearanceMessages);
  const custom = mode === "custom";
  const normalizedValue = /^#[0-9a-f]{6}$/i.test(value)
    ? value.toLowerCase()
    : PRIMARY_COLOR_OPTIONS[0].value;
  const current = PRIMARY_COLOR_OPTIONS.find((option) => option.value === normalizedValue);
  const customPickerClassName = cn(
    PREFERENCE_TILE_CLASS,
    "h-12 w-full size-auto shadow-none",
    custom && !current ? PREFERENCE_TILE_SELECTED_CLASS : PREFERENCE_TILE_IDLE_CLASS,
    !custom && "cursor-not-allowed hover:border-border/70 hover:bg-transparent",
  );
  const customPickerContent = (
    <span className="flex size-full min-w-0 items-center gap-2">
      <span
        aria-hidden
        className="size-5 shrink-0 rounded-full border border-black/10 shadow-xs dark:border-white/20"
        style={{ backgroundColor: normalizedValue }}
      />
      <span className="min-w-0">
        <span className="block truncate text-[12px] font-semibold leading-4">
          {t("primary.custom")}
        </span>
        <span className="block truncate font-mono text-[10px] leading-3 opacity-75">
          {normalizedValue}
        </span>
      </span>
    </span>
  );

  return (
    <div className="w-full">
      <div
        role="radiogroup"
        aria-label={t("primary.title")}
        className={cn(
          "grid grid-cols-2 gap-1.5 transition-opacity duration-(--app-motion-duration-chip) sm:grid-cols-3 lg:grid-cols-4",
          !custom && "opacity-60",
        )}
      >
        {PRIMARY_COLOR_OPTIONS.map((option) => {
          const selected = normalizedValue === option.value;
          const colorName = t(`color.${option.value}`);
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={custom && selected}
              aria-label={t("primary.use", { color: colorName })}
              title={`${colorName} (${option.value})`}
              onClick={() => onColorChange(option.value)}
              disabled={!custom}
              className={cn(
                PREFERENCE_TILE_CLASS,
                "flex items-center gap-2",
                custom && selected ? PREFERENCE_TILE_SELECTED_CLASS : PREFERENCE_TILE_IDLE_CLASS,
                !custom &&
                  "cursor-not-allowed hover:border-border/70 hover:bg-transparent hover:text-muted-foreground",
              )}
            >
              <span
                aria-hidden
                className="size-5 shrink-0 rounded-full border border-black/10 shadow-xs dark:border-white/20"
                style={{ backgroundColor: option.value }}
              />
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-semibold leading-4">
                  {colorName}
                </span>
                <span className="block truncate text-[10px] leading-3 opacity-75">
                  {t(`colorTag.${option.value}`)}
                </span>
              </span>
            </button>
          );
        })}
        {custom ? (
          <ColorPicker
            value={normalizedValue}
            onChange={onColorChange}
            ariaLabel={t("primary.pickCustom")}
            triggerClassName={customPickerClassName}
          >
            {customPickerContent}
          </ColorPicker>
        ) : (
          <button
            type="button"
            disabled
            aria-label={t("primary.pickCustom")}
            className={customPickerClassName}
          >
            {customPickerContent}
          </button>
        )}
      </div>
    </div>
  );
}

function SliderPreferenceValue({
  options,
  value,
  preview,
}: {
  options: ReadonlyArray<AppearancePreferenceOption>;
  value: string;
  preview: ReactNode;
}) {
  const current = options.find((option) => option.value === value);
  return (
    <PreferenceValue
      label={current?.label ?? value}
      description={current?.description}
      preview={preview}
    />
  );
}

function AppearancePreferenceSlider({
  ariaLabel,
  settingName,
  options,
  value,
  onChange,
}: {
  ariaLabel: string;
  /** The setting's name as it reads inside a sentence ("text size"). */
  settingName: string;
  options: ReadonlyArray<AppearancePreferenceOption>;
  value: string;
  onChange: (value: string) => void;
}) {
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const t = useTranslation(settingsAppearanceMessages);
  const progress = options.length > 1 ? (selectedIndex / (options.length - 1)) * 100 : 0;

  return (
    <div className="w-full">
      <input
        aria-label={ariaLabel}
        className={cn(
          "h-5 w-full cursor-pointer appearance-none bg-transparent outline-none",
          "[&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:rounded-full",
          "[&::-webkit-slider-thumb]:mt-[-5px] [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-background [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-sm",
          "[&::-moz-range-track]:h-1.5 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:border-0",
          "[&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-background [&::-moz-range-thumb]:bg-primary [&::-moz-range-thumb]:shadow-sm",
          "focus-visible:[&::-webkit-slider-thumb]:ring-2 focus-visible:[&::-webkit-slider-thumb]:ring-ring focus-visible:[&::-moz-range-thumb]:ring-2 focus-visible:[&::-moz-range-thumb]:ring-ring",
        )}
        max={Math.max(0, options.length - 1)}
        min={0}
        step={1}
        type="range"
        value={selectedIndex}
        style={{
          background: `linear-gradient(to right, var(--color-primary) 0%, var(--color-primary) ${progress}%, color-mix(in srgb, var(--color-muted-foreground) 18%, transparent) ${progress}%, color-mix(in srgb, var(--color-muted-foreground) 18%, transparent) 100%)`,
          borderRadius: "999px",
        }}
        onChange={(event) => {
          const next = options[Number(event.currentTarget.value)];
          if (next) onChange(next.value);
        }}
      />
      <div
        className="mt-1.5 grid gap-1"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((option, index) => {
          const selected = index === selectedIndex;
          return (
            <button
              key={option.value}
              type="button"
              aria-label={t("slider.setTo", { setting: settingName, value: option.label })}
              title={`${option.label} (${option.description})`}
              onClick={() => onChange(option.value)}
              className={cn(
                "flex min-h-7 min-w-0 flex-col items-center justify-start gap-1 rounded-md px-1 py-1 text-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                selected ? "text-foreground" : "text-muted-foreground hover:bg-muted/50",
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  selected ? "bg-primary" : "bg-muted-foreground/35",
                )}
                aria-hidden
              />
              <span className="max-w-full truncate text-[10px] leading-none">{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
