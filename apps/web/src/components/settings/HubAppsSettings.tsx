import {
  type AgentControlExternalIntegration,
  type EnvironmentId,
  type ServerSettings,
  WS_METHODS,
} from "@ryco/contracts";
import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { settingsAgentControlMessages } from "@ryco/client-runtime/i18n/messages/settingsAgentControl";
import { isAgentControlHubApp } from "@ryco/client-runtime/state/settings";
import { AppWindowIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { fetchHubIdentity } from "../../environments/primary";
import { isHostedHubMode } from "../../env";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { hostedCapabilityCopy } from "../../hostedHub/switchTarget";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { errorMessage } from "../../lib/errorMessage";
import { useDesktopWorkspaceState } from "../../platform/desktopWorkspace";
import { useSettingsTarget, type SettingsTarget } from "../../settingsTarget";
import { runtimeModeOptions } from "../chat/sessionPolicyPresentation";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toastManager";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsSelect } from "./SettingsSelect";
import {
  DeviceBound,
  SettingsBlock,
  SettingsPageContainer,
  SettingsRow,
  SettingsRowChipProvider,
  SettingsSection,
} from "./settingsLayout";

const HUB_APP_COMMANDS: ReadonlyArray<ServerSettings["hubApps"]["commands"]> = [
  "off",
  "ask",
  "run",
];

/**
 * Whether the device is linked to a Hub, which is what connected apps come
 * through. `unknown` where this client cannot tell: another device paired
 * directly, or this one while its key store does not answer.
 */
function useDeviceHubLink(target: SettingsTarget | null): "linked" | "unlinked" | "unknown" {
  const workspace = useDesktopWorkspaceState();
  const environmentId = target?.environmentId ?? null;
  // Reached through a Hub, so linked to one.
  const throughHub =
    isHostedHubMode() ||
    workspace.machines.some((machine) => machine.environmentId === environmentId);
  const ownBackend = !throughHub && target?.primary === true;
  const [enrolled, setEnrolled] = useState<string | null>(null);
  useEffect(() => {
    if (!ownBackend) return;
    let current = true;
    void fetchHubIdentity().then(
      (identity) => {
        if (current) setEnrolled(identity.enrolled);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [ownBackend]);
  if (throughHub) return "linked";
  if (!ownBackend || enrolled === null || enrolled === "unknown") return "unknown";
  return enrolled === "active" ? "linked" : "unlinked";
}

/**
 * Connected apps on the device the page shows (`docs/hub-apps.md`): whether apps
 * of the owner's Hub account may use it at all, how far, and which did. The
 * device's own word, so every row writes this device alone and never the shared
 * device settings. Works with Agent Control itself off.
 */
function HubAppsSettings({
  asksToSignIn,
  disabled,
  disabledReason,
}: {
  readonly asksToSignIn: boolean;
  readonly disabled: boolean;
  readonly disabledReason: string | null | undefined;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  const target = useSettingsTarget();
  const hubApps = useSettings((settings) => settings.hubApps);
  const link = useDeviceHubLink(target);
  const device = target?.nodeLabel ?? t("computerUse.thisDevice");

  // Nothing to switch before there is a Hub; a device that left one can still
  // turn off what it had on.
  if (link === "unlinked" && !hubApps.enabled) {
    return asksToSignIn ? null : (
      <SettingsSection
        title={t("hubApps.title")}
        description={t("hubApps.needsHub", { device })}
        bare
      >
        {null}
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={t("hubApps.title")} description={t("hubApps.description")}>
      <HubAppsDeviceRows disabled={disabled} disabledReason={disabledReason} />
    </SettingsSection>
  );
}

/** Connected apps on the device the page shows, for a client without the account's own apps page. */
export function HubAppsSettingsPanel({
  asksToSignIn = false,
}: {
  /** The page already says that apps need an account, so an unlinked device adds nothing. */
  readonly asksToSignIn?: boolean;
}) {
  const target = useSettingsTarget();
  const capability = useHostedRpcCapability(
    WS_METHODS.serverUpdateSettings,
    target?.environmentId ?? null,
  );
  return (
    <SettingsPageContainer>
      <HubAppsSettings
        asksToSignIn={asksToSignIn}
        disabled={!capability.allowed}
        disabledReason={hostedCapabilityCopy(capability, target?.nodeLabel)}
      />
    </SettingsPageContainer>
  );
}

/** The target device's switch, its limits, and the apps that used it. */
export function HubAppsDeviceRows({
  disabled,
  disabledReason,
}: {
  readonly disabled: boolean;
  readonly disabledReason: string | null | undefined;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  const tApps = useTranslation(hubAppsMessages);
  const target = useSettingsTarget();
  const hubApps = useSettings((settings) => settings.hubApps);
  const { updateSettings } = useUpdateSettings();
  const device = target?.nodeLabel ?? t("computerUse.thisDevice");
  return (
    <>
      <SettingsRow
        title={t("hubApps.enable", { device })}
        description={t("hubApps.enableDescription")}
        status={
          disabled && disabledReason ? (
            <span className="text-destructive-foreground">{disabledReason}</span>
          ) : undefined
        }
        control={
          <Switch
            checked={hubApps.enabled}
            disabled={disabled}
            aria-label={t("hubApps.enable", { device })}
            onCheckedChange={(checked) =>
              updateSettings({ hubApps: { ...hubApps, enabled: Boolean(checked) } })
            }
          />
        }
      />
      {hubApps.enabled ? (
        <>
          <SettingsRow
            title={t("hubApps.runWith")}
            description={t("hubApps.runWithDescription")}
            control={
              <SettingsSelect
                value={hubApps.maxRuntimeMode}
                disabled={disabled}
                ariaLabel={t("hubApps.runWith")}
                options={runtimeModeOptions.map((mode) => ({
                  value: mode,
                  label: tApps(`mode.${mode}.label`),
                }))}
                onValueChange={(maxRuntimeMode) =>
                  updateSettings({ hubApps: { ...hubApps, maxRuntimeMode } })
                }
              />
            }
          />
          <SettingsRow
            title={t("hubApps.askFirst")}
            description={t("hubApps.askFirstDescription")}
            control={
              <Switch
                checked={hubApps.approvals === "device"}
                disabled={disabled}
                aria-label={t("hubApps.askFirst")}
                onCheckedChange={(checked) =>
                  updateSettings({
                    hubApps: { ...hubApps, approvals: checked ? "device" : "none" },
                  })
                }
              />
            }
          />
          <SettingsRow
            title={t("hubApps.commands")}
            description={t("hubApps.commandsDescription")}
            status={
              hubApps.commands === "run" &&
              (hubApps.maxRuntimeMode !== "full-access" || hubApps.approvals === "device")
                ? t("hubApps.commandsAtOnceHint")
                : undefined
            }
            control={
              <SettingsSelect
                value={hubApps.commands}
                disabled={disabled}
                ariaLabel={t("hubApps.commands")}
                options={HUB_APP_COMMANDS.map((value) => ({
                  value,
                  label: t(`hubApps.commands.${value}`),
                }))}
                onValueChange={(commands) => updateSettings({ hubApps: { ...hubApps, commands } })}
              />
            }
          />
        </>
      ) : null}
      <DeviceBound>
        {/* The rows above say which device this is; each app need not repeat it. */}
        <SettingsRowChipProvider value={null}>
          <HubAppList
            key={target?.environmentId}
            environmentId={target?.environmentId ?? null}
            enabled={hubApps.enabled}
            disabled={disabled}
          />
        </SettingsRowChipProvider>
      </DeviceBound>
    </>
  );
}

/** The apps that used this device, each of which its owner can block here whatever the Hub says. */
function HubAppList({
  environmentId,
  enabled,
  disabled,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly enabled: boolean;
  readonly disabled: boolean;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  const formatters = useLocaleFormatters();
  const nowMs = useRelativeTimeTick(60_000);
  const [apps, setApps] = useState<ReadonlyArray<AgentControlExternalIntegration> | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const api = useMemo(
    () => (environmentId === null ? undefined : readEnvironmentApi(environmentId)?.agentControl),
    [environmentId],
  );

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const { integrations } = await api.listIntegrations();
      setApps(
        integrations
          .map((detail) => detail.integration)
          .filter(isAgentControlHubApp)
          // The one in use first: an app connected again is listed beside its earlier self.
          .toSorted((left, right) => (right.lastUsedAt ?? "").localeCompare(left.lastUsedAt ?? "")),
      );
    } catch {
      // A device that cannot list them (an older Ryco, Agent Control still
      // starting) has none to show; the switches above work either way.
      setApps([]);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const change = (
    app: AgentControlExternalIntegration,
    action: "revokeIntegration" | "deleteIntegration",
  ) => {
    if (!api) return;
    setBusyId(app.integrationId);
    void api[action]({ integrationId: app.integrationId })
      .then(refresh)
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: t("hubApps.changeFailed", { name: app.displayName }),
          description: errorMessage(error, t("error.unknown")),
        });
      })
      .then(() => setBusyId(null));
  };

  // Off and never used: the switch above says everything.
  if (apps === null || (apps.length === 0 && !enabled)) return null;
  if (apps.length === 0) {
    return (
      <SettingsBlock className="flex items-center justify-between gap-3 text-muted-foreground text-xs">
        {t("hubApps.none")}
        <RefreshButton onRefresh={refresh} />
      </SettingsBlock>
    );
  }
  return (
    <>
      <SettingsBlock className="flex items-center justify-between gap-3 py-2 text-muted-foreground text-xs">
        {t("hubApps.usedHere")}
        <RefreshButton onRefresh={refresh} />
      </SettingsBlock>
      {apps.map((app) => {
        const blocked = app.revokedAt !== null;
        return (
          <SettingsRow
            key={app.integrationId}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <AppWindowIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{app.displayName}</span>
                {blocked ? (
                  <Badge size="sm" variant="secondary">
                    {t("hubApps.blocked")}
                  </Badge>
                ) : null}
              </span>
            }
            description={
              app.lastUsedAt === null
                ? t("hubApps.neverUsed")
                : t("hubApps.lastUsed", {
                    when: formatters.relativeTime(app.lastUsedAt, nowMs, "short"),
                  })
            }
            control={
              <div className="flex shrink-0 items-center gap-1.5">
                {blocked ? null : (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={disabled || busyId === app.integrationId}
                    aria-label={t("hubApps.forgetLabel", { name: app.displayName })}
                    title={t("hubApps.forgetHint")}
                    onClick={() => change(app, "deleteIntegration")}
                  >
                    {t("hubApps.forget")}
                  </Button>
                )}
                {/* Unblocking forgets the row too: the app's next request starts a new one,
                    within whatever the Hub allows it by then. Named for what it lets happen. */}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={disabled || busyId === app.integrationId}
                  aria-label={t(blocked ? "hubApps.unblockLabel" : "hubApps.blockLabel", {
                    name: app.displayName,
                  })}
                  onClick={() => change(app, blocked ? "deleteIntegration" : "revokeIntegration")}
                >
                  {t(blocked ? "hubApps.unblock" : "hubApps.block")}
                </Button>
              </div>
            }
          />
        );
      })}
    </>
  );
}

function RefreshButton({ onRefresh }: { readonly onRefresh: () => Promise<void> }) {
  const t = useTranslation(settingsAgentControlMessages);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground"
            aria-label={t("hubApps.refreshLabel")}
            onClick={() => void onRefresh()}
          >
            <RefreshCwIcon />
          </Button>
        }
      />
      <TooltipPopup>{t("common.refresh")}</TooltipPopup>
    </Tooltip>
  );
}
