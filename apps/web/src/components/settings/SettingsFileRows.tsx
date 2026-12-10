import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsDataMessages } from "@ryco/client-runtime/i18n/messages/settingsData";
import type { EnvironmentId } from "@ryco/contracts";
import { useLayoutEffect, useRef, useState } from "react";

import { useTheme } from "../../hooks/useTheme";
import { useTranslation } from "../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../i18n/formatters";
import { getClientSettingsSnapshot } from "../../hooks/clientSettingsStore";
import { persistClientSettingsUpdate } from "../../hooks/useSettings";
import {
  applyClientSettingsImport,
  buildClientSettingsFile,
  type ClientSettingsFileState,
  type ClientSettingsImportPlan,
  readClientSettingsImportFile,
} from "../../settingsFile/clientSettingsFile";
import {
  buildDeviceSettingsRestoreCommands,
  buildDeviceSettingsSection,
  deviceSettingsRestoreHasWork,
  deviceTakesOwnValueNow,
  pickableRestoreDevices,
  previewDeviceSettingsRestore,
  summarizeDeviceSettingsRestore,
  type DeviceRestoreChange,
  type DeviceRestoreOutcome,
  type DeviceRestorePreview,
  type DeviceRestoreTargets,
  type DeviceSettingsFileKey,
} from "../../settingsFile/deviceSettingsFile";
import {
  applyAppearancePreferencesToDocument,
  getAppearancePreferences,
  setAppearancePreference,
} from "../../themes/appearancePreferences";
import {
  addCustomTheme,
  deleteCustomTheme,
  generateCustomThemeId,
  getAllThemes,
  getCustomThemes,
} from "../../themes/registry";
import { downloadJsonFile } from "../../themes/transport";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { SettingsRow } from "./settingsLayout";
import {
  formatSharedSettingValue,
  SHARED_SETTING_DISPLAY,
} from "./sharedSettings/sharedSettingsCatalog";
import { useSharedSettingsMode } from "./sharedSettings/sharedSettingsMode";
import {
  useSharedSettingsSnapshot,
  useSharedSettingsSource,
  type SharedSettingsSnapshot,
} from "./sharedSettings/sharedSettingsSource";
import { errorMessage } from "~/lib/errorMessage";

function Choice(props: {
  readonly label: string;
  readonly description: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-[13px] text-foreground has-data-disabled:cursor-default has-data-disabled:opacity-64">
      <Checkbox
        className="mt-0.5"
        checked={props.checked}
        disabled={props.disabled === true}
        onCheckedChange={(checked) => props.onChange(checked === true)}
      />
      <span>
        {props.label}
        <span className="block text-xs text-muted-foreground">{props.description}</span>
      </span>
    </label>
  );
}

/** A shared setting's name, as its row shows it. */
function settingTitle(key: DeviceSettingsFileKey): string {
  return SHARED_SETTING_DISPLAY[key].title;
}

type DataTranslator = Translator<typeof settingsDataMessages.source>;

function titles(formatters: LocaleFormatters, keys: ReadonlyArray<DeviceSettingsFileKey>): string {
  return formatters.list(keys.map(settingTitle));
}

/** One change as its row reads values: "Writing style: Conventional -> Repository". */
function changeLine(t: DataTranslator, { key, from, to }: DeviceRestoreChange): string {
  const before = formatSharedSettingValue(key, from);
  const after = formatSharedSettingValue(key, to);
  return before === after
    ? t("preview.edited", { setting: settingTitle(key), value: after })
    : t("preview.change", { setting: settingTitle(key), from: before, to: after });
}

function waitNote(t: DataTranslator, preview: DeviceRestorePreview): string | null {
  if (preview.waits === null || preview.changes.length === 0) return null;
  if (preview.catchesUp) return t("preview.catchesUp");
  return preview.waits === "offline" ? t("preview.offline") : t("preview.readOnly");
}

function DevicePreview({ preview }: { readonly preview: DeviceRestorePreview }) {
  const t = useTranslation(settingsDataMessages);
  const formatters = useLocaleFormatters();
  const notes = [
    preview.changes.length === 0
      ? t("preview.nothing")
      : t("preview.changes", { count: preview.changes.length }),
    waitNote(t, preview),
  ].filter(Boolean);
  return (
    <li data-device-preview={preview.label} className="space-y-1">
      <p className="text-xs">
        <span className="font-medium text-foreground">{preview.label}</span>
        <span className="text-muted-foreground"> · {notes.join(" · ")}</span>
      </p>
      {preview.changes.length > 0 ? (
        <ul
          aria-label={t("preview.changesLabel", { device: preview.label })}
          className="space-y-0.5 text-xs"
        >
          {preview.changes.map((change) => (
            <li key={change.key}>{changeLine(t, change)}</li>
          ))}
        </ul>
      ) : null}
      {preview.keepsOwn.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("preview.keepsOwn", { settings: titles(formatters, preview.keepsOwn) })}
        </p>
      ) : null}
      {preview.becomesOwn.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("preview.becomesOwn", { settings: titles(formatters, preview.becomesOwn) })}
        </p>
      ) : null}
    </li>
  );
}

function outcomeLine(t: DataTranslator, outcome: DeviceRestoreOutcome): string {
  const parts = [
    outcome.applied.length > 0 ? t("outcome.applied", { count: outcome.applied.length }) : null,
    outcome.queued.length > 0 ? t("outcome.queued", { count: outcome.queued.length }) : null,
    ...(["offline", "read-only"] as const).map((reason) => {
      const count = outcome.notApplied.filter((entry) => entry.reason === reason).length;
      if (count === 0) return null;
      return reason === "offline"
        ? t("outcome.notAppliedOffline", { count })
        : t("outcome.notAppliedReadOnly", { count });
    }),
    outcome.kept.some((entry) => entry.reason === "override")
      ? t("outcome.keptOwn", {
          count: outcome.kept.filter((entry) => entry.reason === "override").length,
        })
      : null,
    outcome.kept.some((entry) => entry.reason === "unsupported") ? t("outcome.needsUpdate") : null,
    ...outcome.failed.map((entry) =>
      t("outcome.failed", { setting: settingTitle(entry.key), detail: entry.detail }),
    ),
  ].filter(Boolean);
  return t("outcome.line", {
    device: outcome.label,
    notes: parts.length === 0 ? t("outcome.nothing") : parts.join(" · "),
  });
}

/** Devices the snapshot knows that the source does not list (the settings target). */
function extraDevices(
  snapshot: SharedSettingsSnapshot,
  source: ReturnType<typeof useSharedSettingsSource>,
) {
  const listed = new Set(source.readDevices().map((device) => device.environmentId));
  return snapshot.devices.filter((device) => !listed.has(device.environmentId));
}

/**
 * Data & backup → Settings file: Back up (this app's settings and/or the shared device
 * settings, to one file) and Restore (checked first, every change listed, this app's part all
 * or nothing, the device part to every device or to the devices picked). Nothing changes until
 * Apply.
 */
export function SettingsFileRows({
  shownEnvironmentId,
}: {
  /** The device the settings show: a backup takes its value where the devices disagree. */
  readonly shownEnvironmentId?: EnvironmentId | null;
} = {}) {
  const t = useTranslation(settingsDataMessages);
  const { theme, setTheme, activeThemeId, setActiveTheme } = useTheme();
  const snapshot = useSharedSettingsSnapshot();
  // Apply reads the devices as they are once the app part is saved, not as they were rendered.
  const latestSnapshot = useRef(snapshot);
  useLayoutEffect(() => {
    latestSnapshot.current = snapshot;
  }, [snapshot]);
  const source = useSharedSettingsSource();
  const { mode } = useSharedSettingsMode();
  const preferred =
    shownEnvironmentId ?? (mode.kind === "device" ? mode.environmentId : null) ?? null;
  const inputRef = useRef<HTMLInputElement>(null);
  const knownDevices = snapshot.devices.filter((device) => device.config !== null);

  const [backupOpen, setBackupOpen] = useState(false);
  const [backupApp, setBackupApp] = useState(true);
  const [backupDevices, setBackupDevices] = useState(true);

  const [plan, setPlan] = useState<ClientSettingsImportPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  // This app's part is restored (all or nothing) once; Apply again only retries the devices.
  const [appRestored, setAppRestored] = useState(false);
  const [restoreApp, setRestoreApp] = useState(true);
  const [restoreDevices, setRestoreDevices] = useState(true);
  const [targetsKind, setTargetsKind] = useState<"every" | "chosen">("every");
  const [chosen, setChosen] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [outcomes, setOutcomes] = useState<ReadonlyArray<DeviceRestoreOutcome> | null>(null);

  const currentState = (): ClientSettingsFileState => ({
    client: getClientSettingsSnapshot(),
    appearance: getAppearancePreferences(),
    colorMode: theme,
    activeThemeId,
    customThemes: getCustomThemes(),
  });

  const exportFile = () => {
    const deviceSettings =
      backupDevices && knownDevices.length > 0
        ? buildDeviceSettingsSection({
            devices: snapshot.devices,
            cache: snapshot.cache,
            preferred,
          })
        : undefined;
    const file = buildClientSettingsFile(
      backupApp ? currentState() : null,
      new Date(),
      deviceSettings,
    );
    downloadJsonFile(
      deviceSettings === undefined ? "ryco-client-settings.json" : "ryco-settings.json",
      `${JSON.stringify(file, null, 2)}\n`,
    );
    setBackupOpen(false);
  };

  const closeRestore = () => {
    setPlan(null);
    setOutcomes(null);
    setError(null);
    setAppRestored(false);
  };

  const readFile = (file: File) => {
    setError(null);
    setOutcomes(null);
    setAppRestored(false);
    void readClientSettingsImportFile(file, currentState(), {
      newThemeId: (imported) => generateCustomThemeId(imported.id),
      themeExists: (id) => getAllThemes().some((entry) => entry.id === id),
    })
      .then((next) => {
        setRestoreApp(next.hasAppSettings);
        setRestoreDevices(next.deviceSettings !== null);
        setTargetsKind("every");
        setChosen(
          new Set(
            snapshot.devices.filter(deviceTakesOwnValueNow).map((device) => device.environmentId),
          ),
        );
        setPlan(next);
      })
      .catch((cause: unknown) => setError(errorMessage(cause, t("file.readFailed"))));
  };

  const deviceValues = plan?.deviceSettings?.values ?? null;
  // Picked devices count while they can be written: one that went offline or lost write access
  // since the file was read drops out of the plan (and comes back checked when it returns).
  const pickable = snapshot.devices.filter(deviceTakesOwnValueNow);
  const restoreTargets = (devices: SharedSettingsSnapshot["devices"]): DeviceRestoreTargets =>
    targetsKind === "every"
      ? { kind: "every" }
      : { kind: "chosen", environmentIds: pickableRestoreDevices(devices, chosen) };
  const targets = restoreTargets(snapshot.devices);
  const previews =
    deviceValues === null
      ? []
      : previewDeviceSettingsRestore({ values: deviceValues, devices: snapshot.devices, targets });
  const appWork = plan !== null && restoreApp && plan.changes.length > 0 && !appRestored;
  // Only targets that can be written now, or that take the shared values by themselves later.
  const deviceWork = restoreDevices && deviceSettingsRestoreHasWork(previews);

  const apply = async () => {
    if (!plan) return;
    setApplying(true);
    setError(null);
    if (appWork) {
      try {
        await applyClientSettingsImport(plan, currentState(), {
          addTheme: addCustomTheme,
          removeTheme: deleteCustomTheme,
          setAppearance: (key, value) => {
            setAppearancePreference(key, value);
            applyAppearancePreferencesToDocument();
          },
          setColorMode: setTheme,
          setActiveTheme,
          saveClientSettings: persistClientSettingsUpdate,
        });
        setAppRestored(true);
      } catch (cause) {
        setError(
          t("restore.nothingRestored", {
            error: errorMessage(cause, t("restore.savingFailed")),
          }),
        );
        setApplying(false);
        return;
      }
    }
    if (!deviceWork || deviceValues === null) {
      setApplying(false);
      closeRestore();
      return;
    }
    const now = latestSnapshot.current;
    const commands = buildDeviceSettingsRestoreCommands({
      values: deviceValues,
      devices: now.devices,
      targets: restoreTargets(now.devices),
      nextStamp: () => source.nextStamp(now.devices),
    });
    if (commands === null) {
      setError(appWork ? t("restore.appRestoredSignIn") : t("restore.signIn"));
      setApplying(false);
      return;
    }
    const extra = extraDevices(now, source);
    const runs = [];
    for (const command of commands) {
      try {
        runs.push({ command, result: await source.run(command, extra) });
      } catch (cause) {
        const detail = errorMessage(cause, t("restore.writeFailed"));
        runs.push({
          command,
          result: {
            applied: [],
            notApplied: command.writes.map((write) => ({
              environmentId: write.environmentId,
              label:
                now.devices.find((device) => device.environmentId === write.environmentId)?.label ??
                write.environmentId,
              reason: "failed" as const,
              detail,
            })),
          },
        });
      }
    }
    setOutcomes(summarizeDeviceSettingsRestore(now.devices, runs));
    setApplying(false);
  };

  return (
    <>
      <SettingsRow
        title={t("file.backupTitle")}
        description={t("file.backupDescription")}
        control={
          <Button size="sm" variant="outline" onClick={() => setBackupOpen(true)}>
            {t("file.export")}
          </Button>
        }
      />
      <SettingsRow
        title={t("file.restoreTitle")}
        description={t("file.restoreDescription")}
        status={
          error && !plan ? (
            <span role="alert" className="text-destructive">
              {error}
            </span>
          ) : null
        }
        control={
          <>
            <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()}>
              {t("file.import")}
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              aria-label={t("file.inputLabel")}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) readFile(file);
              }}
            />
          </>
        }
      />

      <Dialog open={backupOpen} onOpenChange={setBackupOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{t("file.backupTitle")}</DialogTitle>
            <DialogDescription>{t("backupDialog.note")}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="grid gap-3">
            <Choice
              label={t("backupDialog.app")}
              description={t("backupDialog.appDescription")}
              checked={backupApp}
              onChange={setBackupApp}
            />
            <Choice
              label={t("backupDialog.devices")}
              description={t("backupDialog.devicesDescription")}
              checked={backupDevices && knownDevices.length > 0}
              disabled={knownDevices.length === 0}
              onChange={setBackupDevices}
            />
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setBackupOpen(false)}>
              {t("file.cancel")}
            </Button>
            <Button
              disabled={!backupApp && !(backupDevices && knownDevices.length > 0)}
              onClick={exportFile}
            >
              {t("file.export")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog open={plan !== null} onOpenChange={(open) => !open && closeRestore()}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{t("file.restoreTitle")}</DialogTitle>
            <DialogDescription>
              {outcomes !== null ? t("restore.done") : t("restore.intro")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="grid gap-5">
            {outcomes !== null ? (
              <ul aria-label={t("restore.resultsLabel")} className="space-y-1 text-xs">
                {outcomes.length === 0 ? <li>{t("restore.noDeviceChanged")}</li> : null}
                {outcomes.map((outcome) => (
                  <li key={outcome.environmentId}>{outcomeLine(t, outcome)}</li>
                ))}
              </ul>
            ) : (
              <>
                {plan?.hasAppSettings && appRestored ? (
                  <p className="text-xs text-muted-foreground">{t("restore.appRestored")}</p>
                ) : null}
                {plan?.hasAppSettings && !appRestored ? (
                  <section className="grid gap-2">
                    <Choice
                      label={t("restore.app")}
                      description={t("restore.appDescription")}
                      checked={restoreApp}
                      onChange={setRestoreApp}
                    />
                    {restoreApp ? (
                      plan.changes.length === 0 ? (
                        <p className="text-xs text-muted-foreground">{t("restore.appUnchanged")}</p>
                      ) : (
                        <ul
                          aria-label={t("restore.changesLabel")}
                          className="space-y-0.5 font-mono text-xs"
                        >
                          {plan.changes.map((change) => (
                            <li key={change}>{change}</li>
                          ))}
                        </ul>
                      )
                    ) : null}
                  </section>
                ) : null}
                {plan?.deviceSettings ? (
                  <section className="grid gap-3">
                    <Choice
                      label={t("restore.devices")}
                      description={t("restore.devicesDescription")}
                      checked={restoreDevices}
                      onChange={setRestoreDevices}
                    />
                    {restoreDevices ? (
                      <>
                        <RadioGroup
                          aria-label={t("restore.targetLabel")}
                          value={targetsKind}
                          onValueChange={(value) =>
                            setTargetsKind(value === "chosen" ? "chosen" : "every")
                          }
                          className="gap-2 ps-7"
                        >
                          <label className="flex cursor-pointer items-start gap-2.5 text-[13px] text-foreground">
                            <Radio value="every" className="mt-0.5" />
                            <span>
                              {t("restore.every")}
                              <span className="block text-xs text-muted-foreground">
                                {t("restore.everyDescription")}
                              </span>
                            </span>
                          </label>
                          <label className="flex cursor-pointer items-start gap-2.5 text-[13px] text-foreground">
                            <Radio value="chosen" className="mt-0.5" />
                            <span>
                              {t("restore.chosen")}
                              <span className="block text-xs text-muted-foreground">
                                {t("restore.chosenDescription")}
                              </span>
                            </span>
                          </label>
                        </RadioGroup>
                        {targetsKind === "chosen" ? (
                          <div
                            className="grid gap-2 ps-14"
                            role="group"
                            aria-label={t("restore.devicesGroup")}
                          >
                            {pickable.map((device) => (
                              <label
                                key={device.environmentId}
                                className="flex cursor-pointer items-center gap-2.5 text-[13px] text-foreground"
                              >
                                <Checkbox
                                  checked={
                                    targets.kind === "chosen" &&
                                    targets.environmentIds.has(device.environmentId)
                                  }
                                  onCheckedChange={(checked) =>
                                    setChosen((current) => {
                                      const next = new Set(current);
                                      if (checked === true) next.add(device.environmentId);
                                      else next.delete(device.environmentId);
                                      return next;
                                    })
                                  }
                                />
                                {device.label}
                              </label>
                            ))}
                          </div>
                        ) : null}
                        <ul
                          aria-label={t("restore.deviceChangesLabel")}
                          className="grid gap-3 ps-7"
                        >
                          {previews.map((preview) => (
                            <DevicePreview key={preview.environmentId} preview={preview} />
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </section>
                ) : null}
                {plan &&
                (plan.warnings.length > 0 || (plan.deviceSettings?.warnings.length ?? 0) > 0) ? (
                  <ul
                    aria-label={t("restore.warningsLabel")}
                    className="space-y-1 text-xs text-muted-foreground"
                  >
                    {[...plan.warnings, ...(plan.deviceSettings?.warnings ?? [])].map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                ) : null}
              </>
            )}
            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            {outcomes !== null ? (
              <Button onClick={closeRestore}>{t("restore.doneButton")}</Button>
            ) : (
              <>
                <Button variant="ghost" onClick={closeRestore}>
                  {t("file.cancel")}
                </Button>
                <Button
                  disabled={applying || (!appWork && !deviceWork)}
                  onClick={() => void apply()}
                >
                  {t("restore.apply")}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
