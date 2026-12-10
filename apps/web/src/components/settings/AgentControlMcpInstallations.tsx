import {
  type AgentControlExternalClientKind,
  type AgentControlMcpInstallation,
  type McpProviderSupport,
  type McpWorkspace,
} from "@ryco/contracts";
import { settingsAgentControlMessages } from "@ryco/client-runtime/i18n/messages/settingsAgentControl";
import { confirmAction } from "../../confirmAction";
import {
  applyMcpInstallationList,
  applyMcpInstallationMutation,
  automaticAgentControlStatus,
  emptyMcpInstallationSettingsState,
  installableAgentControlWorkspaces,
  latestMcpInstallation,
  mcpInstallationStatus,
} from "@ryco/client-runtime/state/settings";
import {
  BotIcon,
  CableIcon,
  CheckCircle2Icon,
  LoaderIcon,
  RefreshCwIcon,
  UnplugIcon,
  WrenchIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { type Translator, useTranslation } from "../../i18n";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { useSettingsTarget } from "../../settingsTarget";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  SettingsBlock,
  SettingsEmpty,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  AgentControlIntegrationFormFields,
  createAgentControlIntegrationForm,
  parseAgentControlIntegrationForm,
  type AgentControlIntegrationForm,
} from "./IntegrationsSettings";
import { retryAgentControlStartup } from "./agentControlStartupRetry";
import { getDriverOption } from "./providerDriverMeta";
import { errorMessage } from "~/lib/errorMessage";

type AgentControlTranslator = Translator<typeof settingsAgentControlMessages.source>;
const EMPTY_PROVIDERS: readonly McpProviderSupport[] = [];
const EMPTY_WORKSPACES: readonly McpWorkspace[] = [];

function providerLabel(provider: McpProviderSupport): string {
  return (
    provider.displayName ??
    getDriverOption(provider.driver)?.label ??
    formatProviderDriverKindLabel(provider.driver)
  );
}

function workspaceLabel(workspace: McpWorkspace): string {
  return (
    workspace.providerDisplayName ??
    getDriverOption(workspace.driver)?.label ??
    formatProviderDriverKindLabel(workspace.driver)
  );
}

function clientKindFor(workspace: McpWorkspace): AgentControlExternalClientKind {
  if (workspace.driver === "codex") return "codex";
  if (workspace.driver === "claudeAgent") return "claude-code";
  return "generic-mcp";
}

function formFor(workspace: McpWorkspace): AgentControlIntegrationForm {
  return {
    ...createAgentControlIntegrationForm(),
    displayName: `${workspaceLabel(workspace)} Agent Control`,
    clientKind: clientKindFor(workspace),
  };
}

function successToast(title: string, description?: string) {
  toastManager.add(stackedThreadToast({ type: "success", title, description }));
}

function failureToast(t: AgentControlTranslator, title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: errorMessage(error, t("error.requestFailed")),
    }),
  );
}

/** The catalog key of an installation's state; mirrors `mcpInstallationStatus`, which picks the tone. */
function installationStatusKey(installation: AgentControlMcpInstallation | undefined) {
  if (!installation) return "install.status.notConnected";
  switch (installation.state) {
    case "connected":
      return "install.status.connected";
    case "repair-needed":
      return "install.status.repairNeeded";
    case "disconnected":
    case "revoked":
      return "install.status.disconnected";
    case "disconnecting":
      return "install.status.disconnecting";
    case "planned":
    case "credential-written":
    case "provider-written":
    case "verifying":
      return "install.status.connecting";
  }
}

/** Keys of `automaticAgentControlStatus`'s label and description. */
function automaticStatusKey(provider: McpProviderSupport) {
  if (!provider.enabled) return "disabled";
  return provider.capabilities.automaticAgentControl === "available" ? "automatic" : "unavailable";
}

export function AgentControlMcpInstallations() {
  const t = useTranslation(settingsAgentControlMessages);
  const settingsTarget = useSettingsTarget();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = settingsTarget?.environmentId ?? primaryEnvironmentId;
  const [providers, setProviders] = useState(EMPTY_PROVIDERS);
  const [workspaces, setWorkspaces] = useState(EMPTY_WORKSPACES);
  const [installations, setInstallations] = useState(emptyMcpInstallationSettingsState);
  const [topology, setTopology] = useState<{
    available: boolean;
    reason: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [customizingId, setCustomizingId] = useState<string | null>(null);
  const [customForm, setCustomForm] = useState(createAgentControlIntegrationForm);

  const environmentApi = useMemo(
    () => (environmentId === null ? undefined : readEnvironmentApi(environmentId)),
    [environmentId],
  );
  const agentControlApi = environmentApi?.agentControl;
  const mcpApi = environmentApi?.mcp;

  const refresh = useCallback(async () => {
    if (!agentControlApi || !mcpApi) {
      setLoading(false);
      return;
    }
    try {
      const [workspaceResult, installationResult, integrationResult] =
        await retryAgentControlStartup(() =>
          Promise.all([
            mcpApi.listWorkspaces(),
            agentControlApi.listMcpInstallations(),
            agentControlApi.listIntegrations(),
          ]),
        );
      setProviders(workspaceResult.providers);
      setWorkspaces(workspaceResult.workspaces);
      setInstallations((current) => applyMcpInstallationList(current, installationResult));
      setTopology(integrationResult.topology);
    } catch (error) {
      failureToast(t, t("install.toast.loadFailed"), error);
    } finally {
      setLoading(false);
    }
  }, [agentControlApi, mcpApi, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const connect = async (workspace: McpWorkspace, customized: boolean) => {
    if (!agentControlApi) return;
    try {
      setBusyId(workspace.id);
      const input = customized
        ? (() => {
            const { clientKind: _clientKind, ...settings } = parseAgentControlIntegrationForm(
              customForm,
              t,
            );
            return { workspaceId: workspace.id, ...settings };
          })()
        : { workspaceId: workspace.id };
      const result = await agentControlApi.connectMcpInstallation(input);
      setInstallations((current) => applyMcpInstallationMutation(current, result));
      setCustomizingId(null);
      successToast(
        t("install.toast.connected", { provider: workspaceLabel(workspace) }),
        t("install.toast.connectedDescription"),
      );
    } catch (error) {
      failureToast(
        t,
        t("install.toast.connectFailed", { provider: workspaceLabel(workspace) }),
        error,
      );
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const repair = async (workspace: McpWorkspace, installation: AgentControlMcpInstallation) => {
    if (!agentControlApi) return;
    try {
      setBusyId(workspace.id);
      const result = await agentControlApi.repairMcpInstallation({
        installationId: installation.installationId,
      });
      setInstallations((current) => applyMcpInstallationMutation(current, result));
      successToast(t("install.toast.repaired", { provider: workspaceLabel(workspace) }));
    } catch (error) {
      failureToast(
        t,
        t("install.toast.repairFailed", { provider: workspaceLabel(workspace) }),
        error,
      );
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const disconnect = async (workspace: McpWorkspace, installation: AgentControlMcpInstallation) => {
    if (!agentControlApi) return;
    if (
      !(await confirmAction(
        t("install.disconnectConfirm", { provider: workspaceLabel(workspace) }),
      ).catch(() => false))
    )
      return;
    try {
      setBusyId(workspace.id);
      const result = await agentControlApi.disconnectMcpInstallation({
        installationId: installation.installationId,
      });
      setInstallations((current) => applyMcpInstallationMutation(current, result));
      successToast(t("install.toast.disconnected", { provider: workspaceLabel(workspace) }));
    } catch (error) {
      failureToast(
        t,
        t("install.toast.disconnectFailed", { provider: workspaceLabel(workspace) }),
        error,
      );
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const installableWorkspaces = installableAgentControlWorkspaces(workspaces);

  return (
    <div data-testid="agent-control-mcp-installations" className="contents">
      <SettingsSection title={t("automatic.title")} description={t("automatic.description")}>
        {loading ? (
          <SettingsBlock className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderIcon className="size-3.5 animate-spin" /> {t("automatic.loading")}
          </SettingsBlock>
        ) : providers.length === 0 ? (
          <SettingsEmpty
            icon={<BotIcon />}
            title={t("automatic.emptyTitle")}
            description={t("automatic.emptyDescription")}
            className="py-8"
          />
        ) : (
          providers.map((provider) => {
            const driver = getDriverOption(provider.driver);
            const Icon = driver?.icon ?? BotIcon;
            const automatic = automaticAgentControlStatus(provider);
            const automaticKey = automaticStatusKey(provider);
            return (
              <SettingsRow
                key={provider.instanceId}
                title={
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{providerLabel(provider)}</span>
                    <span className="truncate font-mono text-[11px] font-normal text-muted-foreground/70">
                      {provider.instanceId}
                    </span>
                  </span>
                }
                description={t(`automatic.status.${automaticKey}Description`)}
                control={
                  <Badge size="sm" variant={automatic.tone}>
                    {t(`automatic.status.${automaticKey}`)}
                  </Badge>
                }
              />
            );
          })
        )}
      </SettingsSection>

      <SettingsSection
        title={t("install.title")}
        description={t("install.description")}
        headerAction={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={t("install.refreshLabel")}
                  disabled={loading}
                  onClick={() => void refresh()}
                >
                  <RefreshCwIcon className={cn(loading && "animate-spin")} />
                </Button>
              }
            />
            <TooltipPopup>{t("common.refresh")}</TooltipPopup>
          </Tooltip>
        }
      >
        {topology && !topology.available ? (
          <SettingsBlock>
            <SettingsNotice tone="warning" title={t("install.unavailableTitle")}>
              {topology.reason ?? t("topology.unproven")}
            </SettingsNotice>
          </SettingsBlock>
        ) : null}

        {!loading && (!agentControlApi || !mcpApi) ? (
          <SettingsEmpty
            icon={<CableIcon />}
            title={t("install.notAvailableTitle")}
            description={t("install.notAvailableDescription")}
            className="py-8"
          />
        ) : !loading && installableWorkspaces.length === 0 ? (
          <SettingsEmpty
            icon={<CableIcon />}
            title={t("install.noProfilesTitle")}
            description={t("install.noProfilesDescription")}
            className="py-8"
          />
        ) : (
          installableWorkspaces.map((workspace) => {
            const installation = latestMcpInstallation(installations.installations, workspace.id);
            const status = mcpInstallationStatus(installation);
            const connected = installation?.state === "connected";
            const repairNeeded = installation?.state === "repair-needed";
            const working = busyId === workspace.id;
            const customizable = customizingId === workspace.id;
            const driver = getDriverOption(workspace.driver);
            const Icon = driver?.icon ?? CableIcon;
            const hasDetails =
              Boolean(installation?.lastError) ||
              Boolean(installation?.preservedUserChanges) ||
              customizable;

            return (
              <SettingsRow
                key={workspace.id}
                title={
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{workspaceLabel(workspace)}</span>
                    <Badge size="sm" variant={status.tone}>
                      {t(installationStatusKey(installation))}
                    </Badge>
                  </span>
                }
                description={
                  <>
                    <span
                      className="block truncate font-mono text-[11px]"
                      title={workspace.displayPath}
                    >
                      {workspace.displayPath}
                    </span>
                    <span className="block">
                      {[
                        t("install.instances", { count: workspace.providerInstances.length }),
                        ...(installation
                          ? [t("install.serverName", { name: installation.serverName })]
                          : []),
                      ].join(" · ")}
                    </span>
                  </>
                }
                control={
                  repairNeeded && installation ? (
                    <Button
                      size="xs"
                      disabled={working || topology?.available === false}
                      onClick={() => void repair(workspace, installation)}
                    >
                      {working ? <LoaderIcon className="animate-spin" /> : <WrenchIcon />}
                      {t("install.repair")}
                    </Button>
                  ) : connected && installation ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={working}
                      onClick={() => void disconnect(workspace, installation)}
                    >
                      {working ? <LoaderIcon className="animate-spin" /> : <UnplugIcon />}
                      {t("install.disconnect")}
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={working || topology?.available === false}
                        onClick={() => {
                          if (customizable) {
                            setCustomizingId(null);
                          } else {
                            setCustomForm(formFor(workspace));
                            setCustomizingId(workspace.id);
                          }
                        }}
                      >
                        {customizable ? t("install.close") : t("install.customize")}
                      </Button>
                      <Button
                        size="xs"
                        disabled={working || topology?.available === false}
                        onClick={() => void connect(workspace, false)}
                      >
                        {working ? <LoaderIcon className="animate-spin" /> : <CheckCircle2Icon />}
                        {t("install.connect")}
                      </Button>
                    </>
                  )
                }
              >
                {hasDetails ? (
                  <div className="flex flex-col gap-3">
                    {installation?.lastError ? (
                      <SettingsNotice tone="error">{installation.lastError}</SettingsNotice>
                    ) : null}
                    {installation?.preservedUserChanges ? (
                      <SettingsNotice tone="warning">{t("install.preserved")}</SettingsNotice>
                    ) : null}
                    {customizable ? (
                      <div className="settings-subsections-enter grid gap-4 rounded-[min(var(--radius-lg),0.625rem)] bg-muted/40 p-4">
                        <p className="text-xs text-muted-foreground">
                          {t("install.customizeHelp")}
                        </p>
                        <AgentControlIntegrationFormFields
                          form={customForm}
                          onChange={setCustomForm}
                          clientLocked
                        />
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            disabled={working || topology?.available === false}
                            onClick={() => void connect(workspace, true)}
                          >
                            {working ? <LoaderIcon className="animate-spin" /> : <CableIcon />}
                            {t("install.connectCustom")}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </SettingsRow>
            );
          })
        )}
      </SettingsSection>
    </div>
  );
}
