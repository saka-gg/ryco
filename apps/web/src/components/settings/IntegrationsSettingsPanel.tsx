import { isElectron, isHostedHubMode } from "../../env";
import { useSettingsTarget } from "../../settingsTarget";
import { WS_METHODS } from "@ryco/contracts";
import type { AgentControlSettings } from "@ryco/contracts/settings";
import { settingsAgentControlMessages } from "@ryco/client-runtime/i18n/messages/settingsAgentControl";

import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { hostedCapabilityCopy } from "../../hostedHub/switchTarget";
import { useSettings } from "../../hooks/useSettings";
import { type Translator, useTranslation } from "../../i18n";
import { ChevronDownIcon, KeyRoundIcon } from "lucide-react";
import { useState } from "react";

import { preloadableLazy, useLazyComponentReady } from "../../lib/preloadableLazy";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { AgentControlMcpInstallations } from "./AgentControlMcpInstallations";
import { ExternalIntegrationsSettings } from "./IntegrationsSettings";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import {
  SettingsBlock,
  SettingsCard,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";

// Renders synchronously once loaded (a `React.lazy` boundary held its fallback
// for React's 300 ms Suspense reveal throttle). The section's own preload
// starts it on desktops that offer Computer Use.
const ComputerUseSettings = preloadableLazy(() =>
  import("./ComputerUseSettings").then((module) => module.ComputerUseSettings),
);

/**
 * The device page's Computer use, for the settings page's code-split loader.
 * On desktops that offer Computer Use it resolves only once that chunk has
 * loaded too, so the part's first commit renders it instead of its loading
 * state. A failed load still resolves: the part reports it itself.
 */
export async function loadDeviceComputerUseSettings(): Promise<typeof DeviceComputerUseSettings> {
  if (window.desktopBridge?.computerUse) await ComputerUseSettings.preload();
  return DeviceComputerUseSettings;
}

/**
 * A device's Computer use: this computer's native controls in the desktop app,
 * otherwise where they are. Operating system permissions are approved on the
 * device itself.
 */
export function DeviceComputerUseSettings() {
  const t = useTranslation(settingsAgentControlMessages);
  const target = useSettingsTarget();
  const localDevice = isElectron && !isHostedHubMode() && target?.primary === true;
  if (localDevice && window.desktopBridge?.computerUse) return <ComputerUseSection />;
  const label = target?.nodeLabel ?? t("computerUse.thisDevice");
  return (
    <SettingsSection
      title={t("computerUse.permissionsTitle")}
      description={
        localDevice || target?.primary
          ? t("computerUse.needsDesktop", { device: label })
          : t("computerUse.openOnDevice", { device: label })
      }
      bare
    >
      {null}
    </SettingsSection>
  );
}

/** Agent Control on the device the page shows. */
export function AgentControlSettingsPanel() {
  return (
    <SettingsPageContainer>
      <NodeIntegrationsSettingsPanel />
    </SettingsPageContainer>
  );
}

function ComputerUseSection() {
  // Loading renders as an ordinary commit; a failed load mounts the section,
  // which reports the error.
  const t = useTranslation(settingsAgentControlMessages);
  const ready = useLazyComponentReady(ComputerUseSettings, true);
  if (ready) return <ComputerUseSettings />;
  return (
    <SettingsSection title={t("computerUse.title")}>
      <SettingsBlock className="text-xs text-muted-foreground">
        {t("computerUse.loading")}
      </SettingsBlock>
    </SettingsSection>
  );
}

function NodeIntegrationsSettingsPanel() {
  const t = useTranslation(settingsAgentControlMessages);
  const enabled = useSettings((settings) => settings.agentControl.enabled);
  const target = useSettingsTarget();
  const settingsCapability = useHostedRpcCapability(
    WS_METHODS.serverUpdateSettings,
    target?.environmentId ?? null,
  );
  const settingsReason = hostedCapabilityCopy(settingsCapability, target?.nodeLabel);
  const [manualSetupOpen, setManualSetupOpen] = useState(false);

  return (
    <>
      <SettingsSection title={t("agentControl.title")} description={t("agentControl.description")}>
        <SharedSettingRow
          settingKey="agentControl"
          title={t("agentControl.enable")}
          description={
            enabled ? t("agentControl.enabledDescription") : t("agentControl.disabledDescription")
          }
          status={
            !settingsCapability.allowed && settingsReason ? (
              <span className="text-destructive-foreground">{settingsReason}</span>
            ) : undefined
          }
          compareBy={selectEnabled}
          applyField={applyEnabled}
          formatValue={(value) => (value.enabled ? t("common.on") : t("common.off"))}
          render={(control) => (
            <Switch
              checked={control.value.enabled}
              disabled={!settingsCapability.allowed || control.disabled}
              onCheckedChange={(checked) =>
                control.onChange({ ...control.value, enabled: Boolean(checked) })
              }
              aria-label={sharedControlLabel(t("agentControl.enable"), control)}
            />
          )}
        />
      </SettingsSection>
      {enabled ? (
        <>
          <DelegationLimitsSection
            disabled={!settingsCapability.allowed}
            disabledReason={settingsReason}
          />
          <AgentControlMcpInstallations />
          <SettingsCard>
            <SettingsRow
              title={
                <span className="flex items-center gap-2">
                  <KeyRoundIcon className="size-3.5 text-muted-foreground" />
                  {t("manual.title")}
                </span>
              }
              description={t("manual.description")}
              control={
                <Button
                  size="xs"
                  variant="ghost"
                  aria-expanded={manualSetupOpen}
                  onClick={() => setManualSetupOpen((open) => !open)}
                >
                  {manualSetupOpen ? t("manual.hide") : t("manual.show")}
                  <ChevronDownIcon
                    className={cn(
                      "transition-transform duration-(--app-motion-duration-chip)",
                      manualSetupOpen && "rotate-180",
                    )}
                  />
                </Button>
              }
            />
          </SettingsCard>
          {manualSetupOpen ? (
            <div className="settings-panel-enter">
              <ExternalIntegrationsSettings />
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

// Each row compares only the part of Agent Control it edits.
const selectEnabled = (value: AgentControlSettings) => value.enabled;
const selectMaxDepth = (value: AgentControlSettings) => value.delegation.maxDepth;
const selectMaxTasks = (value: AgentControlSettings) => value.delegation.maxTasksPerTree;
// And edits only that part of each device's own value, keeping the rest of it.
const applyEnabled = (current: AgentControlSettings, edited: AgentControlSettings) => ({
  ...current,
  enabled: edited.enabled,
});
const applyMaxDepth = (current: AgentControlSettings, edited: AgentControlSettings) => ({
  ...current,
  delegation: { ...current.delegation, maxDepth: edited.delegation.maxDepth },
});
const applyMaxTasks = (current: AgentControlSettings, edited: AgentControlSettings) => ({
  ...current,
  delegation: { ...current.delegation, maxTasksPerTree: edited.delegation.maxTasksPerTree },
});

type AgentControlTranslator = Translator<typeof settingsAgentControlMessages.source>;

const NO_LIMIT = "none";
const depthOptions = (t: AgentControlTranslator): ReadonlyArray<SettingsSelectOption<string>> => [
  { value: NO_LIMIT, label: t("delegation.noLimit") },
  { value: "1", label: t("delegation.oneLevel") },
  ...[2, 3, 5].map((count) => ({
    value: String(count),
    label: t("delegation.levels", { count }),
  })),
];
const taskOptions = (t: AgentControlTranslator): ReadonlyArray<SettingsSelectOption<string>> => [
  { value: NO_LIMIT, label: t("delegation.noLimit") },
  ...[10, 25, 50, 100, 250].map((count) => ({
    value: String(count),
    label: t("delegation.tasks", { count }),
  })),
];

const limitValue = (limit: number | null) => (limit === null ? NO_LIMIT : String(limit));
const parseLimit = (value: string) => (value === NO_LIMIT ? null : Number.parseInt(value, 10));
/** A saved limit the list doesn't offer (set elsewhere) stays selectable as itself. */
const withCurrent = (
  options: ReadonlyArray<SettingsSelectOption<string>>,
  limit: number | null,
  label: (limit: number) => string,
) =>
  limit === null || options.some((option) => option.value === String(limit))
    ? options
    : [...options, { value: String(limit), label: label(limit) }];

/**
 * The person's opt-in limits on agents delegating to agents (`ryco_create_threads`). Part of
 * the shared Agent Control setting; each row compares and edits its own limit.
 */
function DelegationLimitsSection({
  disabled,
  disabledReason,
}: {
  disabled: boolean;
  disabledReason: string | null | undefined;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  const status =
    disabled && disabledReason ? (
      <span className="text-destructive-foreground">{disabledReason}</span>
    ) : undefined;
  return (
    <SettingsSection title={t("delegation.title")} description={t("delegation.description")}>
      <SharedSettingRow
        settingKey="agentControl"
        title={t("delegation.depthTitle")}
        description={t("delegation.depthDescription")}
        status={status}
        compareBy={selectMaxDepth}
        applyField={applyMaxDepth}
        field="maxDepth"
        formatValue={(value) =>
          value.delegation.maxDepth === null
            ? t("delegation.noLimit")
            : t("delegation.levels", { count: value.delegation.maxDepth })
        }
        render={(control) => (
          <SettingsSelect
            value={limitValue(control.value.delegation.maxDepth)}
            disabled={disabled || control.disabled}
            ariaLabel={sharedControlLabel(t("delegation.depthTitle"), control)}
            options={withCurrent(depthOptions(t), control.value.delegation.maxDepth, (limit) =>
              t("delegation.levels", { count: limit }),
            )}
            onValueChange={(value) =>
              control.onChange({
                ...control.value,
                delegation: { ...control.value.delegation, maxDepth: parseLimit(value) as never },
              })
            }
          />
        )}
      />
      <SharedSettingRow
        settingKey="agentControl"
        title={t("delegation.tasksTitle")}
        description={t("delegation.tasksDescription")}
        compareBy={selectMaxTasks}
        applyField={applyMaxTasks}
        field="maxTasksPerTree"
        formatValue={(value) =>
          value.delegation.maxTasksPerTree === null
            ? t("delegation.noLimit")
            : t("delegation.tasks", { count: value.delegation.maxTasksPerTree })
        }
        render={(control) => (
          <SettingsSelect
            value={limitValue(control.value.delegation.maxTasksPerTree)}
            disabled={disabled || control.disabled}
            ariaLabel={sharedControlLabel(t("delegation.tasksTitle"), control)}
            options={withCurrent(
              taskOptions(t),
              control.value.delegation.maxTasksPerTree,
              (limit) => t("delegation.tasks", { count: limit }),
            )}
            onValueChange={(value) =>
              control.onChange({
                ...control.value,
                delegation: {
                  ...control.value.delegation,
                  maxTasksPerTree: parseLimit(value) as never,
                },
              })
            }
          />
        )}
      />
    </SettingsSection>
  );
}
