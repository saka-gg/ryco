"use client";

import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import { CheckIcon } from "lucide-react";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ProviderInstanceId, ProviderDriverKind } from "@ryco/contracts";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { ColorSwatchPicker } from "./ColorSwatchPicker";
import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { Button } from "../ui/button";
import { Gemini, type Icon } from "../Icons";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";
import { DRIVER_OPTION_BY_VALUE, DRIVER_OPTIONS } from "./providerDriverMeta";
import { ProviderSettingsForm } from "./ProviderSettingsForm";
import { AcpRegistrySettings } from "./AcpRegistrySettings";
import { isAcpAgentConfigComplete } from "@ryco/client-runtime/state/settings/acpAgentConfig";
import {
  newProviderInstanceConfig,
  providerInstanceIdError,
  uniqueProviderInstanceId,
} from "@ryco/client-runtime/state/settings/providerInstanceSettings";
import { deriveProviderSettingsFields } from "@ryco/client-runtime/state/settings/providerSettingsFields";
import { AnimatedHeight } from "../AnimatedHeight";
import { errorMessage } from "~/lib/errorMessage";

const PROVIDER_ACCENT_SWATCHES = [
  "#2563eb",
  "#16a34a",
  "#ea580c",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
] as const;

const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
const DEFAULT_DRIVER_OPTION = DRIVER_OPTIONS[0]!;
const EMPTY_CONFIG_DRAFT: Record<string, unknown> = {};
interface ComingSoonDriverOption {
  readonly value: ProviderDriverKind;
  readonly label: string;
  readonly icon: Icon;
}

const COMING_SOON_DRIVER_OPTIONS: readonly ComingSoonDriverOption[] = [
  {
    value: ProviderDriverKind.make("gemini"),
    // oxlint-disable-next-line ryco/no-untranslated-text -- a product name
    label: "Gemini",
    icon: Gemini,
  },
];

/** A provider another device has, to add here under the same id and name (no config, no secrets). */
export interface AddProviderInstancePreset {
  readonly driver: ProviderDriverKind;
  readonly displayName: string | null;
  readonly instanceId: ProviderInstanceId;
}

interface AddProviderInstanceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (instanceId: ProviderInstanceId) => void;
  /** Starts at Identity with the driver, name and id filled in. */
  preset?: AddProviderInstancePreset | null;
}

export function AddProviderInstanceDialog({
  open,
  onOpenChange,
  onCreated,
  preset = null,
}: AddProviderInstanceDialogProps) {
  // Uncompiled on purpose: Babel's React Compiler never compiled this function
  // (it bails on value blocks inside try/catch). Oxc can, but its render reads
  // have not been audited for purity yet. Remove after that audit.
  "use no memo";
  const t = useTranslation(settingsProvidersMessages);
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  // The dialog folds into the row of the instance it just added.
  const createdInstanceIdRef = useRef<ProviderInstanceId | null>(null);
  useEffect(() => {
    if (open) createdInstanceIdRef.current = null;
  }, [open]);

  const [wizardStep, setWizardStep] = useState(0);
  const [driver, setDriver] = useState<ProviderDriverKind>(DEFAULT_DRIVER_KIND);
  const [label, setLabel] = useState("");
  const [accentColor, setAccentColor] = useState<string>("");
  const [instanceId, setInstanceId] = useState("");
  const [instanceIdDirty, setInstanceIdDirty] = useState(false);
  // Driver-specific config drafts keyed by driver so toggling between drivers
  // during the same dialog session does not lose in-progress input.
  const [configByDriver, setConfigByDriver] = useState<Record<string, Record<string, unknown>>>({});
  // Errors are suppressed until the user has tried to submit once. After that
  // they update live so fixing the problem clears the message in place.
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);

  const existingIds = useMemo(
    () => new Set(Object.keys(settings.providerInstances ?? {})),
    [settings.providerInstances],
  );

  // Reset the form every time the dialog opens so each creation starts
  // from a clean slate.
  useEffect(() => {
    if (!open) return;
    setDriver(preset?.driver ?? DEFAULT_DRIVER_KIND);
    setLabel(preset?.displayName ?? "");
    setAccentColor("");
    setInstanceId(preset?.instanceId ?? "");
    setWizardStep(preset ? 1 : 0);
    setInstanceIdDirty(preset !== null);
    setConfigByDriver({});
    setHasAttemptedSubmit(false);
  }, [open, preset]);

  // Auto-derive the instance id from driver + label until the user types
  // in the Instance ID field directly (after which they own its value). The
  // label is optional, so an empty one still yields a free id
  // (`<driver>_instance`), as does a label whose id is taken (`_2`, `_3`).
  useEffect(() => {
    if (instanceIdDirty) return;
    setInstanceId(uniqueProviderInstanceId(driver, label, existingIds));
  }, [driver, label, instanceIdDirty, existingIds]);

  const driverOption = DRIVER_OPTION_BY_VALUE[driver] ?? DEFAULT_DRIVER_OPTION;
  const driverSettingsFields = useMemo(
    () => deriveProviderSettingsFields(driverOption),
    [driverOption],
  );
  const instanceIdError = providerInstanceIdError(instanceId, existingIds);
  const showInstanceIdError = hasAttemptedSubmit && instanceIdError !== null;
  const previewLabel = label.trim() || t("add.previewLabel", { driver: driverOption.label });
  const wizardSteps = ["driver", "identity", "config"] as const;
  const wizardStepSummaries = [driverOption.label, previewLabel, null] as const;

  const configDraft = configByDriver[driver] ?? EMPTY_CONFIG_DRAFT;
  const setConfigDraft = useCallback(
    (config: Record<string, unknown> | undefined) => {
      setConfigByDriver((existing) => {
        const next = { ...existing };
        if (config === undefined || Object.keys(config).length === 0) {
          delete next[driver];
        } else {
          next[driver] = config;
        }
        return next;
      });
    },
    [driver],
  );

  const handleSave = useCallback(() => {
    setHasAttemptedSubmit(true);
    // The id is edited on the Identity step; show it there with its error
    // instead of leaving "Add instance" silently doing nothing.
    if (instanceIdError !== null) {
      setWizardStep(1);
      return;
    }
    if (driver === "acpRegistry" && !isAcpAgentConfigComplete(configDraft)) return;

    const nextInstance = newProviderInstanceConfig({
      driver,
      label,
      accentColor,
      config: configByDriver[driver],
    });
    // `ProviderInstanceId.make` revalidates the slug; we've already checked
    // it via `validateInstanceId`, but going through the brand constructor
    // keeps the type boundary honest and guards against any future drift in
    // the slug rules.
    const brandedId = ProviderInstanceId.make(instanceId);
    const nextMap = {
      ...settings.providerInstances,
      [brandedId]: nextInstance,
    };
    try {
      updateSettings({ providerInstances: nextMap });
      createdInstanceIdRef.current = brandedId;
      onCreated?.(brandedId);
      toastManager.add({
        type: "success",
        title: t("add.added"),
        description: t("add.addedDescription", { driver: driverOption.label, id: instanceId }),
      });
      onOpenChange(false);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("add.failed"),
        description: errorMessage(error, t("add.failedFallback")),
      });
    }
  }, [
    driver,
    driverOption,
    configByDriver,
    configDraft,
    instanceId,
    instanceIdError,
    label,
    accentColor,
    onOpenChange,
    onCreated,
    settings.providerInstances,
    t,
    updateSettings,
  ]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        className="max-w-xl overflow-hidden"
        morph={{
          target: (origin) => {
            const created = createdInstanceIdRef.current;
            if (!created) return origin;
            return (
              document.querySelector<HTMLElement>(
                `[data-provider-instance-id="${CSS.escape(created)}"]`,
              ) ?? origin
            );
          },
        }}
      >
        <div className="flex min-h-0 flex-col overflow-hidden border-foreground/10 bg-background shadow-2xl">
          <DialogHeader className="border-b border-border/70 bg-background">
            <DialogTitle>{t("add.title")}</DialogTitle>
            <DialogDescription>{t("add.description")}</DialogDescription>
            <div className="grid grid-cols-3 gap-2">
              {wizardSteps.map((step, index) => (
                <button
                  key={step}
                  type="button"
                  className={cn(
                    "grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] gap-x-2 rounded-lg border px-3 py-2 text-left",
                    index === wizardStep
                      ? "border-primary bg-primary/10 ring-1 ring-primary/25"
                      : index < wizardStep
                        ? "border-border bg-background"
                        : "border-border bg-muted/40",
                  )}
                  onClick={() => setWizardStep(index)}
                >
                  <span
                    className={cn(
                      "row-span-2 mt-0.5 grid size-4 place-items-center rounded-full border",
                      index < wizardStep
                        ? "border-primary bg-primary text-primary-foreground"
                        : index === wizardStep
                          ? "border-primary bg-background"
                          : "border-muted-foreground/35 bg-background",
                    )}
                    aria-hidden
                  >
                    {index < wizardStep ? <CheckIcon className="size-3" /> : null}
                  </span>
                  <span className="text-[10px] font-medium uppercase text-muted-foreground">
                    {t("add.stepNumber", { number: index + 1 })}
                  </span>
                  <span className="truncate text-xs font-semibold text-foreground">
                    {t(`add.step.${step}`)}
                    {index < wizardStep && wizardStepSummaries[index]
                      ? `: ${wizardStepSummaries[index]}`
                      : ""}
                  </span>
                </button>
              ))}
            </div>
          </DialogHeader>

          <div
            data-slot="dialog-panel"
            className="space-y-4 border-b border-border/70 bg-muted/20 px-6 py-5"
          >
            <AnimatedHeight>
              <div className={cn("grid gap-2", wizardStep !== 0 && "hidden")}>
                <span
                  id="add-instance-driver-label"
                  className="text-xs font-medium text-foreground"
                >
                  {t("add.step.driver")}
                </span>
                <RadioGroup
                  value={driver}
                  onValueChange={(value) => setDriver(ProviderDriverKind.make(value))}
                  aria-labelledby="add-instance-driver-label"
                  className="grid grid-cols-2 gap-2.5"
                >
                  {DRIVER_OPTIONS.map((option) => {
                    const IconComponent = option.icon;
                    const isSelected = option.value === driver;
                    return (
                      <RadioPrimitive.Root
                        key={option.value}
                        value={option.value}
                        className={cn(
                          "relative flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-3 text-left outline-none transition-[background-color,border-color,box-shadow]",
                          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                          isSelected
                            ? "border-primary bg-background shadow-sm ring-2 ring-primary/35"
                            : "border-border bg-background hover:border-foreground/20 hover:bg-muted/50",
                        )}
                      >
                        <IconComponent className="size-5 shrink-0" aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                          {option.label}
                        </span>
                        {option.badgeLabel ? (
                          <Badge variant="warning" size="sm">
                            {option.badgeLabel}
                          </Badge>
                        ) : null}
                      </RadioPrimitive.Root>
                    );
                  })}
                  {COMING_SOON_DRIVER_OPTIONS.map((option) => {
                    const IconComponent = option.icon;
                    return (
                      <RadioPrimitive.Root
                        key={option.value}
                        value={option.value}
                        disabled
                        className={cn(
                          "relative flex cursor-not-allowed items-center gap-3 rounded-lg border border-border bg-background px-3 py-3 text-left opacity-55 outline-none",
                        )}
                      >
                        <IconComponent
                          className="size-5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                          {option.label}
                        </span>
                        <Badge variant="warning" size="sm">
                          {t("add.comingSoon")}
                        </Badge>
                      </RadioPrimitive.Root>
                    );
                  })}
                </RadioGroup>
              </div>

              <label className={cn("grid gap-2", wizardStep !== 1 && "hidden")}>
                <span className="text-xs font-medium text-foreground">{t("add.label")}</span>
                <Input
                  className="bg-background"
                  placeholder={t("add.labelPlaceholder")}
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                />
                <span className="text-[11px] text-muted-foreground">{t("add.labelHint")}</span>
              </label>

              <label className={cn("grid gap-2", wizardStep !== 1 && "hidden")}>
                <span className="text-xs font-medium text-foreground">{t("add.instanceId")}</span>
                <Input
                  className="bg-background"
                  // oxlint-disable-next-line ryco/no-untranslated-text -- a sample instance id
                  placeholder={`${driver}_work`}
                  value={instanceId}
                  onChange={(event) => {
                    setInstanceIdDirty(true);
                    setInstanceId(event.target.value);
                  }}
                  aria-invalid={showInstanceIdError}
                />
                {showInstanceIdError ? (
                  <span className="text-[11px] text-destructive">{instanceIdError}</span>
                ) : (
                  <span className="text-[11px] text-muted-foreground">
                    {t("add.instanceIdHint")}
                  </span>
                )}
              </label>

              <div className={cn("grid gap-2", wizardStep !== 1 && "hidden")}>
                <span className="text-xs font-medium text-foreground">{t("add.accent")}</span>
                <ColorSwatchPicker
                  ariaLabel={t("add.accentLabel")}
                  value={normalizeProviderAccentColor(accentColor) ?? null}
                  swatches={PROVIDER_ACCENT_SWATCHES}
                  defaultOption={{ label: t("add.noAccent") }}
                  onChange={(next) => setAccentColor(next ?? "")}
                />
                <span className="text-[11px] text-muted-foreground">{t("add.accentHint")}</span>
              </div>

              {driver === "acpRegistry" ? (
                wizardStep === 2 ? (
                  <AcpRegistrySettings
                    value={configDraft}
                    onChange={setConfigDraft}
                    variant="dialog"
                  />
                ) : null
              ) : driverSettingsFields.length > 0 ? (
                <div className={cn("grid gap-4", wizardStep !== 2 && "hidden")}>
                  <ProviderSettingsForm
                    definition={driverOption}
                    value={configDraft}
                    idPrefix={`add-provider-${driver}`}
                    variant="dialog"
                    onChange={setConfigDraft}
                  />
                </div>
              ) : wizardStep === 2 ? (
                <div className="grid gap-2">
                  <p className="text-sm text-muted-foreground">{t("add.noConfig")}</p>
                </div>
              ) : null}
            </AnimatedHeight>
          </div>

          <DialogFooter className="border-t bg-background">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (wizardStep === 0) {
                  onOpenChange(false);
                  return;
                }
                setWizardStep((step) => Math.max(0, step - 1));
              }}
            >
              {wizardStep === 0 ? t("add.cancel") : t("add.back")}
            </Button>
            {wizardStep < wizardSteps.length - 1 ? (
              <Button size="sm" onClick={() => setWizardStep((step) => Math.min(2, step + 1))}>
                {t("add.next")}
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={handleSave}
                disabled={driver === "acpRegistry" && !isAcpAgentConfigComplete(configDraft)}
              >
                {t("add.submit")}
              </Button>
            )}
          </DialogFooter>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
