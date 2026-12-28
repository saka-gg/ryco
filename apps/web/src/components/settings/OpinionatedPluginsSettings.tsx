import {
  CheckCircle2Icon,
  CircleAlertIcon,
  CircleDashedIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LoaderIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentTokenMode,
  OpinionatedPluginCatalogItem,
  OpinionatedPluginStatus,
} from "@ryco/contracts";
import { DEFAULT_AGENT_TOKEN_MODE } from "@ryco/contracts";
import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import { settingSharedAtVersion } from "@ryco/shared/settingsSharing";
import { tokenSavingOn } from "@ryco/shared/tokenSaving";
import { settingsPluginsMessages } from "@ryco/client-runtime/i18n/messages/settingsPlugins";
import {
  canInstallOpinionatedPlugin,
  groupOpinionatedPluginStatuses,
  opinionatedPluginName,
  opinionatedPluginStatus,
  opinionatedPluginStatusKey,
  opinionatedPluginTargetLabel,
  replaceOpinionatedPluginStatus,
  sortOpinionatedPlugins,
} from "@ryco/client-runtime/state/settings/opinionatedPlugins";

import { readEnvironmentApi } from "../../environmentApi";
import { useSettings } from "../../hooks/useSettings";
import { type Translator, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import {
  SharedSettingRow,
  sharedControlLabel,
  type SharedSettingControl,
} from "./sharedSettings/SharedSettingRow";
import { useSettingsTarget } from "../../settingsTarget";
import { tokenModeOptions, tokenModePresentation } from "../../tokenModePresentation";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  SETTINGS_INSET_CLASS,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  SettingsBlock,
} from "./settingsLayout";
import { errorMessage } from "~/lib/errorMessage";

type PluginsTranslator = Translator<typeof settingsPluginsMessages.source>;

/** Who a plugin target installs for: this machine, or a provider by name. */
function pluginTargetLabel(t: PluginsTranslator, status: OpinionatedPluginStatus): string {
  return status.targetKind === "global"
    ? t("plugins.targetSystem")
    : opinionatedPluginTargetLabel(status);
}

function statusIcon(status: OpinionatedPluginStatus) {
  switch (status.state) {
    case "installed":
      return <CheckCircle2Icon className="size-3.5 text-success-foreground" />;
    case "not-installed":
      return <CircleDashedIcon className="size-3.5 text-muted-foreground" />;
    case "unsupported":
    case "error":
      return <CircleAlertIcon className="size-3.5 text-warning-foreground" />;
  }
}

function PluginTargetRow({
  status,
  isInstalling,
  onInstall,
}: {
  status: OpinionatedPluginStatus;
  isInstalling: boolean;
  onInstall: (status: OpinionatedPluginStatus) => void;
}) {
  const t = useTranslation(settingsPluginsMessages);
  const canInstall = canInstallOpinionatedPlugin(status);
  const presentation = opinionatedPluginStatus(status);
  return (
    <div className="flex flex-col gap-3 border-t border-border/60 py-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <div className="flex min-h-5 flex-wrap items-center gap-2">
          {statusIcon(status)}
          <span className="truncate text-[13px] font-medium text-foreground">
            {pluginTargetLabel(t, status)}
          </span>
          <Badge variant={presentation.tone} size="sm">
            {t(`pluginStatus.${status.state}`)}
          </Badge>
          {status.version ? (
            <span className="font-mono text-[11px] text-muted-foreground/70">{status.version}</span>
          ) : null}
        </div>
        {status.detail ? (
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground/80">
            {status.detail}
          </p>
        ) : null}
        {status.manualSteps.length > 0 ? (
          <div className="space-y-1 pt-1">
            {status.manualSteps.map((step) => (
              <p
                key={step}
                className="break-words font-mono text-[11px] leading-relaxed text-muted-foreground"
              >
                {step}
              </p>
            ))}
          </div>
        ) : null}
      </div>
      {canInstall ? (
        <Button
          size="xs"
          variant="outline"
          disabled={isInstalling}
          className="self-start sm:self-auto"
          onClick={() => onInstall(status)}
        >
          {isInstalling ? (
            <LoaderIcon className="size-3.5 animate-spin" />
          ) : (
            <DownloadIcon className="size-3.5" />
          )}
          {t("plugins.install")}
        </Button>
      ) : null}
    </div>
  );
}

function TokenModeSelect({
  control,
}: {
  readonly control: SharedSettingControl<"defaultAgentTokenMode">;
}) {
  const t = useTranslation(settingsPluginsMessages);
  const selectedMode = control.value ?? DEFAULT_AGENT_TOKEN_MODE;
  const selected = tokenModePresentation[selectedMode];
  const SelectedIcon = selected.icon;
  return (
    <Select
      value={control.value ?? DEFAULT_AGENT_TOKEN_MODE}
      disabled={control.disabled}
      onValueChange={(value) => control.onChange(value as AgentTokenMode)}
    >
      <SelectTrigger
        size="sm"
        className="w-full sm:w-52"
        aria-label={sharedControlLabel(t("tokenMode.selectLabel"), control)}
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <SelectedIcon className="size-4 shrink-0 text-muted-foreground" />
          <SelectValue>{t(`tokenMode.${selectedMode}.trigger`)}</SelectValue>
        </span>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false} className="w-60">
        {tokenModeOptions.map((mode) => {
          const option = tokenModePresentation[mode];
          const OptionIcon = option.icon;
          return (
            <SelectItem key={mode} hideIndicator value={mode}>
              <div className="grid min-w-0 gap-0.5">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <OptionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  {t(`tokenMode.${mode}.label`)}
                </span>
                <span className="text-muted-foreground text-xs leading-4">
                  {t(`tokenMode.${mode}.description`)}
                </span>
              </div>
            </SelectItem>
          );
        })}
      </SelectPopup>
    </Select>
  );
}

/** The plugins Ryco offers for it, listed while token saving is on. */
function PluginCatalogue() {
  const t = useTranslation(settingsPluginsMessages);
  const settingsTarget = useSettingsTarget();
  const [plugins, setPlugins] = useState<ReadonlyArray<OpinionatedPluginCatalogItem>>([]);
  const [statuses, setStatuses] = useState<ReadonlyArray<OpinionatedPluginStatus>>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const loadingRef = useRef(false);

  const loadPlugins = useCallback(() => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setIsLoading(true);
    const server = settingsTarget
      ? readEnvironmentApi(settingsTarget.environmentId)?.server
      : ensureLocalApi().server;
    if (!server) {
      setIsLoading(false);
      loadingRef.current = false;
      return;
    }
    void Promise.all([server.listOpinionatedPlugins(), server.checkOpinionatedPlugins()])
      .then(([catalog, statusResult]) => {
        setPlugins(sortOpinionatedPlugins(catalog.plugins));
        setStatuses(statusResult.statuses);
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("plugins.toast.loadFailed"),
            description: errorMessage(error, t("error.unknown")),
          }),
        );
      })
      .finally(() => {
        loadingRef.current = false;
        setIsLoading(false);
      });
  }, [settingsTarget, t]);

  useEffect(() => {
    loadPlugins();
  }, [loadPlugins]);

  const statusesByPlugin = useMemo(() => groupOpinionatedPluginStatuses(statuses), [statuses]);

  const openDocs = (plugin: OpinionatedPluginCatalogItem) => {
    const url = plugin.docsUrl ?? plugin.homepageUrl;
    void ensureLocalApi()
      .shell.openExternal(url)
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("plugins.toast.docsFailed"),
            description: errorMessage(error, t("error.unknown")),
          }),
        );
      });
  };

  const install = (status: OpinionatedPluginStatus) => {
    const localApi = ensureLocalApi();
    const server = settingsTarget
      ? readEnvironmentApi(settingsTarget.environmentId)?.server
      : localApi.server;
    if (!server) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("plugins.toast.installUnavailable"),
          description: settingsTarget?.nodeLabel
            ? t("plugins.toast.nodeNotConnected", { node: settingsTarget.nodeLabel })
            : t("plugins.toast.serverNotConnected"),
        }),
      );
      return;
    }
    const label = pluginTargetLabel(t, status);
    const pluginName = opinionatedPluginName(plugins, status.pluginId);
    void localApi.dialogs
      .confirm(t("plugins.installConfirm", { plugin: pluginName, target: label }))
      .then((confirmed) => {
        if (!confirmed) return;
        const key = opinionatedPluginStatusKey(status);
        setInstallingKey(key);
        return server
          .installOpinionatedPlugin({
            pluginId: status.pluginId,
            ...(status.providerInstanceId ? { providerInstanceId: status.providerInstanceId } : {}),
          })
          .then((result) => {
            setStatuses((current) => replaceOpinionatedPluginStatus(current, result.status));
            toastManager.add({
              type: "success",
              title: t("plugins.toast.installed", { plugin: pluginName }),
              description:
                result.commands.length > 0 ? result.commands[result.commands.length - 1] : label,
            });
            loadPlugins();
          })
          .catch((error: unknown) => {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: t("plugins.toast.installFailed"),
                description: errorMessage(error, t("error.unknown")),
              }),
            );
          })
          .finally(() => setInstallingKey(null));
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("plugins.toast.confirmFailed"),
            description: errorMessage(error, t("error.unknown")),
          }),
        );
      });
  };

  return (
    <SettingsSection
      title={t("plugins.title")}
      headerAction={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                className="size-5 rounded-sm p-0 text-muted-foreground hover:text-foreground"
                disabled={isLoading}
                onClick={() => loadPlugins()}
                aria-label={t("plugins.refresh")}
              >
                {isLoading ? (
                  <LoaderIcon className="size-3 animate-spin" />
                ) : (
                  <RefreshCwIcon className="size-3" />
                )}
              </Button>
            }
          />
          <TooltipPopup side="top">{t("plugins.refresh")}</TooltipPopup>
        </Tooltip>
      }
    >
      {plugins.length === 0 && isLoading ? (
        <SettingsBlock className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderIcon className="size-3.5 animate-spin" />
          {t("plugins.loading")}
        </SettingsBlock>
      ) : null}

      {plugins.map((plugin) => {
        const pluginStatuses = statusesByPlugin.get(plugin.id) ?? [];
        const installedCount = pluginStatuses.filter(
          (status) => status.state === "installed",
        ).length;
        return (
          <SettingsRow
            key={plugin.id}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate">{plugin.name}</span>
                <Badge variant={installedCount > 0 ? "success" : "outline"} size="sm">
                  {installedCount > 0
                    ? t("plugins.installedCount", { count: installedCount })
                    : t("plugins.available")}
                </Badge>
              </span>
            }
            description={plugin.summary}
            status={
              <span className="flex flex-wrap gap-1.5">
                <Badge variant="info" size="sm">
                  {t(`pluginImpact.${plugin.impact}`)}
                </Badge>
                <Badge variant="outline" size="sm">
                  {t(`pluginScope.${plugin.scope}`)}
                </Badge>
              </span>
            }
            control={
              <Button size="xs" variant="ghost" onClick={() => openDocs(plugin)}>
                <ExternalLinkIcon className="size-3.5" />
                {t("plugins.docs")}
              </Button>
            }
          >
            <div className="rounded-[min(var(--radius-lg),0.625rem)] bg-muted/40 px-3">
              {pluginStatuses.length === 0 ? (
                <p className="py-3 text-xs text-muted-foreground">{t("plugins.noTargets")}</p>
              ) : (
                pluginStatuses.map((status) => (
                  <PluginTargetRow
                    key={opinionatedPluginStatusKey(status)}
                    status={status}
                    isInstalling={installingKey === opinionatedPluginStatusKey(status)}
                    onInstall={install}
                  />
                ))
              )}
            </div>
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}

/**
 * A plugin that runs from a hook of its own in the agents, which the switch does not reach (RTK).
 * Read once per device while token saving is off; says nothing when there is none.
 */
function StillRunningNote() {
  const t = useTranslation(settingsPluginsMessages);
  const settingsTarget = useSettingsTarget();
  const environmentId = settingsTarget?.environmentId;
  const [commands, setCommands] = useState<ReadonlyArray<string>>([]);
  useEffect(() => {
    let current = true;
    setCommands([]);
    const server =
      environmentId === undefined
        ? ensureLocalApi().server
        : readEnvironmentApi(environmentId)?.server;
    void server
      ?.checkOpinionatedPlugins({ pluginId: "rtk" })
      .then(({ statuses }) => {
        if (current) setCommands(statuses.flatMap((status) => status.removalCommands ?? []));
      })
      // Only a hint: the row says what matters without it.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [environmentId]);
  if (commands.length === 0) return null;
  return (
    <div
      className={cn(SETTINGS_INSET_CLASS, "pb-3.5 text-muted-foreground text-xs leading-relaxed")}
      role="note"
    >
      <p>{t("tokenSaving.stillRuns")}</p>
      {commands.map((command) => (
        <code key={command} className="mt-1 block select-all break-words font-mono text-[11px]">
          {command}
        </code>
      ))}
    </div>
  );
}

/** Sharing version 5 brought the switch; an older device keeps its token mode without one. */
const nodeHasTokenSaving = (config: NodeSettingsConfig): boolean =>
  settingSharedAtVersion(config.environment.capabilities.settingsSharingVersion, "tokenSaving");

export function OpinionatedPluginsSettingsPanel() {
  const t = useTranslation(settingsPluginsMessages);
  const on = useSettings(tokenSavingOn);
  return (
    <SettingsPageContainer>
      <SettingsSection title={t("tokenSaving.title")}>
        <SharedSettingRow
          settingKey="tokenSaving"
          description={t("tokenSaving.description")}
          knowsSetting={nodeHasTokenSaving}
          unknownSettingStatus={t("tokenSaving.unsupportedStatus")}
          render={(control) => (
            <Switch
              checked={control.value}
              disabled={control.disabled}
              onCheckedChange={(checked) => control.onChange(Boolean(checked))}
              aria-label={sharedControlLabel(t("tokenSaving.title"), control)}
            />
          )}
        />
        {on ? (
          <SharedSettingRow
            settingKey="defaultAgentTokenMode"
            description={t("tokenMode.description")}
            render={(control) => <TokenModeSelect control={control} />}
          />
        ) : (
          <StillRunningNote />
        )}
      </SettingsSection>
      {on ? <PluginCatalogue /> : null}
    </SettingsPageContainer>
  );
}
