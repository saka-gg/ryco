import { Schema } from "effect";
import { useThreadsVisibleWhileSharing } from "../../sharingMode";
import { confirmAction } from "../../confirmAction";
import { useServerConfig } from "../../rpc/serverState";
import { ProjectDefaultsSection } from "./ProjectDefaultsSection";
import { StorageSettings } from "./StorageSettings";
import { DeviceHostsSettings } from "./DeviceHostsSettings";
import { DeviceIdentitySettings } from "./DeviceIdentitySettings";
import { SessionImportSettings } from "./SessionImportSettings";
import { useAppPreferencesLabel } from "../../deviceName";
import { settingsRestorePlan } from "./settingsRestore";
import { selectArchivedThreadGroups } from "@ryco/client-runtime/state/threads/archivedThreadGroups";
import { OnboardingReplaySetting } from "../onboarding/OnboardingReplaySetting";
import { SourceControlPreferences } from "./SourceControlPreferences";
import { ComposerSettings } from "./ComposerSettings";
import { TimeFormatSetting } from "./TimeFormatSetting";
import { QuitShortcutSetting } from "./QuitShortcutSetting";
import { ThreadNotificationSettings } from "./ThreadNotificationSettings";
import { WindowCaptureSettings } from "./WindowCaptureSettings";
import { CliCommandSettings } from "./CliCommandSettings";
import { UsageLimitSettings } from "./UsageLimitSettings";
import { UsagePriceSettings } from "./UsagePriceSettings";
import { ResponseStreamingSettings } from "./ResponseStreamingSettings";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import { ArchiveIcon, ArchiveX, MessageCircleDashedIcon } from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  ORCHESTRATION_WS_METHODS,
  EDITORS,
  type EditorId,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@ryco/contracts";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { CHAT_PROJECT_LABEL } from "@ryco/client-runtime/state/composer";
import { DEFAULT_UNIFIED_SETTINGS, WorktreeBranchPrefix } from "@ryco/contracts/settings";
import { APP_BASE_NAME, APP_VERSION } from "../../branding";
import {
  canCheckForUpdate,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateFailure,
  getDesktopUpdateInstallConfirmationMessage,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
} from "../../components/desktopUpdate.logic";
import {
  isEditorPreferenceEligible,
  resolveAndPersistPreferredEditor,
} from "../../editorPreferences";
import { isElectron } from "../../env";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { useHostedHubStore } from "../../hostedHub/state";
import { hostedCapabilityCopy, hostedSwitchTargetLabel } from "../../hostedHub/switchTarget";
import { useLongPress } from "../../hooks/useLongPress";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useTheme } from "../../hooks/useTheme";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { setDesktopUpdateState, useDesktopUpdateState } from "../../rpc/desktopUpdateAtoms";
import { ensureLocalApi, readLocalApi } from "../../localApi";
import { useShallow } from "zustand/react/shallow";
import {
  selectProjectsAcrossEnvironments,
  selectThreadShellsAcrossEnvironments,
  useStore,
} from "../../store";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  SettingResetButton,
  SettingsNotice,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { LifecycleSuggestionSettings } from "./LifecycleSettings";
import { ProjectFavicon } from "../ProjectFavicon";
import { RycoLetterMark } from "../RycoLetterMark";
import { useServerAvailableEditors, useServerObservability } from "../../rpc/serverState";
import { describeDesktopUpdateTrack } from "./desktopUpdateTrack";
import { settingsMessages } from "@ryco/client-runtime/i18n/messages/settings";
import { settingsInboxMessages } from "@ryco/client-runtime/i18n/messages/settingsInbox";
import { settingsNodeMessages } from "@ryco/client-runtime/i18n/messages/settingsNode";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import { settingsUpdatesMessages } from "@ryco/client-runtime/i18n/messages/settingsUpdates";
import { useTranslation, type Translator } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { NightlyAppSettings } from "./NightlyAppSettings";
import { openWhatsNewDialog, preloadWhatsNewDialog } from "../whatsNew/whatsNewDialogStore";
import { getEditorIcon, getEditorLabel } from "./SettingsPanels.editor";
import { isNodeSettingsTargetReadOnly, settingsScopeLabel } from "./settingsSections.logic";
import { useSettingsEditingScope, useSettingsTarget } from "../../settingsTarget";
import { errorMessage } from "~/lib/errorMessage";

function EditorOptionIcon({ editor }: { editor: EditorId }) {
  const IconComponent = getEditorIcon(editor, navigator.platform);
  if (!IconComponent) return null;
  return <IconComponent aria-hidden="true" className="size-4 text-muted-foreground" />;
}

function AboutVersionTitle() {
  const t = useTranslation(settingsUpdatesMessages);
  return (
    <span className="inline-flex items-center gap-2">
      <span>{t("about.version")}</span>
      <code className="text-[11px] font-medium text-muted-foreground">{APP_VERSION}</code>
    </span>
  );
}

const REPOSITORY_URL = "https://github.com/saka-gg/ryco";

function openExternalLink(url: string, t: Translator<typeof settingsUpdatesMessages.source>) {
  void ensureLocalApi()
    .shell.openExternal(url)
    .catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("about.linkFailed"),
          description: errorMessage(error, t("about.linkFailedDescription")),
        }),
      );
    });
}

function AboutBrandingHeader() {
  const t = useTranslation(settingsUpdatesMessages);
  return (
    <div className="flex flex-col items-center gap-2 px-4 pt-6 pb-5 text-center sm:px-5">
      <RycoLetterMark className="h-14 text-foreground" />
      <h3 className="text-base font-semibold tracking-tight text-foreground">{APP_BASE_NAME}</h3>
      <div className="space-y-0.5 text-[11px] text-muted-foreground">
        <p>
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => openExternalLink(REPOSITORY_URL, t)}
          >
            {REPOSITORY_URL.replace("https://", "")}
          </Button>
        </p>
      </div>
    </div>
  );
}

function UpdateTrackRow({ scopeLabel }: { readonly scopeLabel: string }) {
  const updateState = useDesktopUpdateState();
  const tUpdates = useTranslation(settingsUpdatesMessages);
  const updateTrack = describeDesktopUpdateTrack(
    {
      channel: updateState?.channel ?? "latest",
      currentVersion: updateState?.currentVersion ?? "",
    },
    tUpdates,
  );
  return (
    <SettingsRow
      title={tUpdates("about.updateTrack")}
      description={updateTrack.description}
      scope={scopeLabel}
      control={<span className="text-sm text-muted-foreground">{updateTrack.label}</span>}
    />
  );
}

function AboutVersionSection({
  scopeLabel,
  includeUpdateTrack,
}: {
  readonly scopeLabel: string;
  readonly includeUpdateTrack: boolean;
}) {
  const t = useTranslation(settingsUpdatesMessages);
  const updateState = useDesktopUpdateState();

  const handleButtonClick = useCallback(async () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;

    const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";

    if (action === "download") {
      void bridge
        .downloadUpdate()
        .then((result) => {
          setDesktopUpdateState(result.state);
        })
        .catch((error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("about.downloadFailed"),
              description: errorMessage(error, t("about.downloadFailedDescription")),
            }),
          );
        });
      return;
    }

    if (action === "install") {
      const confirmed = await confirmAction(
        getDesktopUpdateInstallConfirmationMessage(
          updateState ?? { availableVersion: null, downloadedVersion: null },
        ),
      ).catch(() => false);
      if (!confirmed) return;
      void bridge
        .installUpdate()
        .then((result) => {
          setDesktopUpdateState(result.state);
        })
        .catch((error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("about.installFailed"),
              description: errorMessage(error, t("about.installFailedDescription")),
            }),
          );
        });
      return;
    }

    if (typeof bridge.checkForUpdate !== "function") return;
    void bridge
      .checkForUpdate()
      .then((result) => {
        setDesktopUpdateState(result.state);
        if (!result.checked) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("about.checkFailed"),
              description: result.state.message ?? t("about.checkUnavailable"),
            }),
          );
        }
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("about.checkFailed"),
            description: errorMessage(error, t("about.checkFailedDescription")),
          }),
        );
      });
  }, [updateState, t]);

  const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";
  const buttonTooltip = updateState ? getDesktopUpdateButtonTooltip(updateState) : null;
  const buttonDisabled =
    action === "none"
      ? !canCheckForUpdate(updateState)
      : isDesktopUpdateButtonDisabled(updateState);

  const actionLabel: Record<string, string> = {
    download: t("about.download"),
    install: t("about.install"),
  };
  const statusLabel: Record<string, string> = {
    checking: t("about.checking"),
    downloading: t("about.downloading"),
    "up-to-date": t("about.upToDate"),
  };
  const buttonLabel =
    actionLabel[action] ?? statusLabel[updateState?.status ?? ""] ?? t("about.checkForUpdates");
  const updateFailure = updateState ? getDesktopUpdateFailure(updateState) : null;
  const description =
    updateFailure ??
    (action === "download" || action === "install"
      ? t("about.updateAvailable")
      : t("about.currentVersion"));

  return (
    <>
      <SettingsRow
        title={<AboutVersionTitle />}
        description={description}
        scope={scopeLabel}
        control={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant={action === "install" ? "default" : "outline"}
                  disabled={buttonDisabled}
                  onClick={handleButtonClick}
                >
                  {buttonLabel}
                </Button>
              }
            />
            {buttonTooltip ? <TooltipPopup>{buttonTooltip}</TooltipPopup> : null}
          </Tooltip>
        }
      />
      {includeUpdateTrack ? <UpdateTrackRow scopeLabel={scopeLabel} /> : null}
    </>
  );
}

export function useSettingsRestore(onRestored?: () => void) {
  const t = useTranslation(settingsMessages);
  const { list } = useLocaleFormatters();
  const { theme, setTheme } = useTheme();
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();

  const editingScope = useSettingsEditingScope();
  const plan = settingsRestorePlan(settings, theme, editingScope);
  const changedSettingLabels = plan.keys.map((key) => t(`restore.setting.${key}`));
  const restoreDefaults = useCallback(async () => {
    if (changedSettingLabels.length === 0) return;
    const confirmed = await (readLocalApi() ?? ensureLocalApi()).dialogs.confirm(
      t("restore.confirm", { settings: list(changedSettingLabels) }),
    );
    if (!confirmed) return;
    if (plan.resetTheme) setTheme("system");
    updateSettings(plan.patch);
    onRestored?.();
  }, [plan, changedSettingLabels, list, t, onRestored, setTheme, updateSettings]);

  return {
    changedSettingLabels,
    restoreDefaults,
  };
}

/** The scope labels a General block's rows carry, for this app and the device shown. */
function useGeneralScopeLabels() {
  const settingsTarget = useSettingsTarget();
  const appLabel = useAppPreferencesLabel();
  const scopeOptions = {
    appLabel,
    nativeClient: isElectron,
    nodeLabel: settingsTarget?.nodeLabel ?? null,
  };
  return {
    local: settingsScopeLabel("browser", scopeOptions),
    device: settingsScopeLabel("device", scopeOptions),
    node: settingsScopeLabel("node", scopeOptions),
  };
}

/** The editor that opens folders and files. Projects & worktrees on the settings page. */
export function DefaultEditorSetting() {
  const t = useTranslation(settingsProjectsMessages);
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const availableEditors = useServerAvailableEditors();
  const localScopeLabel = useGeneralScopeLabels().local;
  return (
    <SettingsRow
      title={t("editor.title")}
      description={
        (availableEditors ?? []).length > 0 ? t("editor.description") : t("editor.noneInstalled")
      }
      owner="client"
      scope={localScopeLabel}
      resetAction={
        settings.preferredEditor !== DEFAULT_UNIFIED_SETTINGS.preferredEditor ? (
          <SettingResetButton
            label={t("editor.resetName")}
            onClick={() =>
              updateSettings({
                preferredEditor: DEFAULT_UNIFIED_SETTINGS.preferredEditor,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={settings.preferredEditor ?? "__auto__"}
          onValueChange={(value) => {
            if (value === "__auto__") {
              updateSettings({ preferredEditor: null });
              return;
            }
            const match = EDITORS.find((e) => e.id === value);
            if (match) updateSettings({ preferredEditor: match.id as EditorId });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={t("editor.title")}>
            {settings.preferredEditor ? (
              <EditorOptionIcon editor={settings.preferredEditor} />
            ) : null}
            <SelectValue>
              {settings.preferredEditor
                ? getEditorLabel(settings.preferredEditor, navigator.platform)
                : t("editor.auto")}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value="__auto__">
              <span className="inline-flex items-center gap-2">
                <span aria-hidden="true" className="size-4" />
                {t("editor.auto")}
              </span>
            </SelectItem>
            {EDITORS.filter(
              (editor) =>
                (availableEditors ?? []).includes(editor.id) &&
                isEditorPreferenceEligible(editor.id),
            ).map((editor) => (
              <SelectItem key={editor.id} hideIndicator value={editor.id}>
                <span className="inline-flex items-center gap-2">
                  <EditorOptionIcon editor={editor.id} />
                  {getEditorLabel(editor.id, navigator.platform)}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

/** Whether the device checks its provider CLIs for updates. Updates on the settings page. */
export function ProviderUpdateCheckSettings() {
  const t = useTranslation(settingsUpdatesMessages);
  return (
    <SettingsSection title={t("providers.title")} owner="node">
      <SharedSettingRow
        settingKey="enableProviderUpdateChecks"
        description={t("providers.description")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks}
        resetLabel={t("providers.resetName")}
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel(t("providers.name"), control)}
          />
        )}
      />
    </SettingsSection>
  );
}

/** Agent CPU priority on the device. A device page's Power on the settings page. */
export function AgentProcessPrioritySettings() {
  const t = useTranslation(settingsNodeMessages);
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const serverConfig = useServerConfig();
  const supportsAgentProcessPriority =
    serverConfig?.environment.capabilities.agentProcessPriority === true;
  const settingsTarget = useSettingsTarget();
  const editingScope = useSettingsEditingScope();
  // As for usage-limit recovery: an older node would drop the key, and client-only editing or an
  // unreachable or read-only node cannot change it.
  const agentProcessPriorityDisabled =
    !supportsAgentProcessPriority || isNodeSettingsTargetReadOnly(editingScope, settingsTarget);
  const nodeScopeLabel = useGeneralScopeLabels().node;
  return (
    <SettingsSection title={t("priority.title")} owner="node">
      <SettingsRow
        title={t("priority.name")}
        description={t("priority.description")}
        owner="node"
        scope={nodeScopeLabel}
        status={supportsAgentProcessPriority ? undefined : t("priority.unsupported")}
        resetAction={
          !agentProcessPriorityDisabled &&
          settings.lowerAgentProcessPriority !==
            DEFAULT_UNIFIED_SETTINGS.lowerAgentProcessPriority ? (
            <SettingResetButton
              label={t("priority.resetName")}
              onClick={() =>
                updateSettings({
                  lowerAgentProcessPriority: DEFAULT_UNIFIED_SETTINGS.lowerAgentProcessPriority,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.lowerAgentProcessPriority}
            disabled={agentProcessPriorityDisabled}
            onCheckedChange={(checked) =>
              updateSettings({ lowerAgentProcessPriority: Boolean(checked) })
            }
            aria-label={t("priority.name")}
          />
        }
      />
    </SettingsSection>
  );
}

/**
 * Simulators and emulators on the device: whether Ryco uses them at all, and whether agents get
 * the device tools. A device page's Simulators tab on the settings page.
 */
export function SimulatorSettings() {
  const t = useTranslation(settingsNodeMessages);
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const serverConfig = useServerConfig();
  const supported = serverConfig?.environment.capabilities.deviceSettings === true;
  const settingsTarget = useSettingsTarget();
  const editingScope = useSettingsEditingScope();
  // An older node would drop the keys, and client-only editing or an unreachable or read-only
  // node cannot change them.
  const disabled = !supported || isNodeSettingsTargetReadOnly(editingScope, settingsTarget);
  const nodeScopeLabel = useGeneralScopeLabels().node;
  const status = supported ? undefined : t("simulators.unsupported");
  const resetFor = (key: "devicesEnabled" | "agentDevicesEnabled", label: string) =>
    !disabled && settings[key] !== DEFAULT_UNIFIED_SETTINGS[key] ? (
      <SettingResetButton
        label={label}
        onClick={() => updateSettings({ [key]: DEFAULT_UNIFIED_SETTINGS[key] })}
      />
    ) : null;
  return (
    <>
      <SettingsSection title={t("simulators.title")} owner="node">
        <SettingsRow
          title={t("simulators.useName")}
          description={t("simulators.useDescription")}
          owner="node"
          scope={nodeScopeLabel}
          status={status}
          resetAction={resetFor("devicesEnabled", t("simulators.useName"))}
          control={
            <Switch
              checked={settings.devicesEnabled}
              disabled={disabled}
              onCheckedChange={(checked) => updateSettings({ devicesEnabled: Boolean(checked) })}
              aria-label={t("simulators.useName")}
            />
          }
        />
        <SettingsRow
          title={t("simulators.agentsName")}
          description={t("simulators.agentsDescription")}
          owner="node"
          scope={nodeScopeLabel}
          status={status ?? (settings.devicesEnabled ? undefined : t("simulators.agentsOff"))}
          resetAction={resetFor("agentDevicesEnabled", t("simulators.agentsName"))}
          control={
            <Switch
              checked={settings.devicesEnabled && settings.agentDevicesEnabled}
              disabled={disabled || !settings.devicesEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ agentDevicesEnabled: Boolean(checked) })
              }
              aria-label={t("simulators.agentsName")}
            />
          }
        />
      </SettingsSection>
      <DeviceHostsSettings />
    </>
  );
}

/**
 * Preview port forwarding on the device: whether clients with terminal access may forward its
 * localhost ports to their own machine (`@ryco/shared/previewTunnel`). A device page's Access tab.
 */
export function PreviewForwardingSettings() {
  const t = useTranslation(settingsNodeMessages);
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const serverConfig = useServerConfig();
  // An older node has no tunnel and would drop the key.
  const supported = serverConfig?.previewTunnel === true;
  const settingsTarget = useSettingsTarget();
  const editingScope = useSettingsEditingScope();
  const disabled = !supported || isNodeSettingsTargetReadOnly(editingScope, settingsTarget);
  const nodeScopeLabel = useGeneralScopeLabels().node;
  return (
    <SettingsSection title={t("previews.title")} owner="node">
      <SettingsRow
        title={t("previews.name")}
        description={t("previews.description")}
        owner="node"
        scope={nodeScopeLabel}
        status={supported ? undefined : t("previews.unsupported")}
        resetAction={
          !disabled &&
          settings.previewPortForwarding !== DEFAULT_UNIFIED_SETTINGS.previewPortForwarding ? (
            <SettingResetButton
              label={t("previews.resetName")}
              onClick={() =>
                updateSettings({
                  previewPortForwarding: DEFAULT_UNIFIED_SETTINGS.previewPortForwarding,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={supported && settings.previewPortForwarding}
            disabled={disabled}
            onCheckedChange={(checked) =>
              updateSettings({ previewPortForwarding: Boolean(checked) })
            }
            aria-label={t("previews.name")}
          />
        }
      />
    </SettingsSection>
  );
}

/** New threads and worktree defaults stored on the device. Projects & worktrees on the settings page. */
export function ProjectsAndThreadsSettings() {
  const t = useTranslation(settingsProjectsMessages);
  const isPhoneTier = usePresentationTier() === "phone";
  const serverConfig = useServerConfig();
  const supportsProjectPreferences =
    serverConfig?.environment.capabilities.projectPreferences === true;
  return (
    <SettingsSection title={t("threads.title")}>
      {(!supportsProjectPreferences || isPhoneTier) && (
        <>
          <SharedSettingRow
            settingKey="defaultThreadEnvMode"
            description={t("threads.mode.description")}
            defaultValue={DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode}
            resetLabel={t("threads.mode.resetName")}
            render={(control) => (
              <Select
                value={control.value}
                disabled={control.disabled}
                onValueChange={(value) => {
                  if (value === "local" || value === "worktree") control.onChange(value);
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-44"
                  aria-label={sharedControlLabel(t("threads.mode.name"), control)}
                >
                  <SelectValue>
                    {control.value === "worktree"
                      ? t("threads.mode.worktree")
                      : t("threads.mode.local")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="local">
                    {t("threads.mode.local")}
                  </SelectItem>
                  <SelectItem hideIndicator value="worktree">
                    {t("threads.mode.worktree")}
                  </SelectItem>
                </SelectPopup>
              </Select>
            )}
          />

          {!isPhoneTier && (
            <SharedSettingRow
              settingKey="worktreeBranchPrefix"
              description={t("threads.prefix.description")}
              defaultValue={DEFAULT_UNIFIED_SETTINGS.worktreeBranchPrefix}
              resetLabel={t("threads.prefix.resetName")}
              render={(control) => (
                <DraftInput
                  className="w-full sm:w-72"
                  value={control.value}
                  disabled={control.disabled}
                  onCommit={(next) => {
                    const prefix = next.trim();
                    if (!Schema.is(WorktreeBranchPrefix)(prefix)) {
                      toastManager.add({
                        type: "error",
                        title: t("threads.prefix.invalidTitle"),
                        description: t("threads.prefix.invalidDescription"),
                      });
                      return;
                    }
                    control.onChange(prefix);
                  }}
                  // oxlint-disable-next-line ryco/no-untranslated-text -- a sample branch prefix
                  placeholder="ryco"
                  spellCheck={false}
                  autoCapitalize="none"
                  aria-label={sharedControlLabel(t("threads.prefix.name"), control)}
                />
              )}
            />
          )}
        </>
      )}

      {/* Every node has it, also one with project defaults, where a project may override it. */}
      {!isPhoneTier && (
        <SharedSettingRow
          settingKey="worktreeBranchChangeTypes"
          description={t("threads.changeTypes.description")}
          defaultValue={DEFAULT_UNIFIED_SETTINGS.worktreeBranchChangeTypes}
          resetLabel={t("threads.changeTypes.resetName")}
          render={(control) => (
            <Switch
              checked={control.value}
              disabled={control.disabled}
              onCheckedChange={(checked) => control.onChange(Boolean(checked))}
              aria-label={sharedControlLabel(t("threads.changeTypes.name"), control)}
            />
          )}
        />
      )}

      {!isPhoneTier && (
        <SharedSettingRow
          settingKey="continueThreadsAfterRestart"
          description={t("threads.continue.description")}
          defaultValue={DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterRestart}
          resetLabel={t("threads.continue.resetName")}
          render={(control) => (
            <Switch
              checked={control.value}
              disabled={control.disabled}
              onCheckedChange={(checked) => control.onChange(Boolean(checked))}
              aria-label={sharedControlLabel(t("threads.continue.name"), control)}
            />
          )}
        />
      )}

      <SharedSettingRow
        settingKey="addProjectBaseDirectory"
        description={t("threads.baseDirectory.description")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory}
        resetLabel={t("threads.baseDirectory.resetName")}
        render={(control) => (
          <DraftInput
            className="w-full sm:w-72"
            value={control.value}
            disabled={control.disabled}
            onCommit={(next) => control.onChange(next)}
            placeholder="~/"
            spellCheck={false}
            aria-label={sharedControlLabel(t("threads.baseDirectory.name"), control)}
          />
        )}
      />
    </SettingsSection>
  );
}

/** Ask before archiving, deleting or unpinning a thread. Rows of a confirmations section. */
export function ThreadConfirmationSettings() {
  const t = useTranslation(settingsInboxMessages);
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const localScopeLabel = useGeneralScopeLabels().local;
  return (
    <>
      <SettingsRow
        title={t("confirm.archiveTitle")}
        description={t("confirm.archiveDescription")}
        owner="client"
        scope={localScopeLabel}
        resetAction={
          settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive ? (
            <SettingResetButton
              label={t("confirm.archiveResetName")}
              onClick={() =>
                updateSettings({
                  confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.confirmThreadArchive}
            onCheckedChange={(checked) =>
              updateSettings({ confirmThreadArchive: Boolean(checked) })
            }
            aria-label={t("confirm.archiveLabel")}
          />
        }
      />

      <SettingsRow
        title={t("confirm.deleteTitle")}
        description={t("confirm.deleteDescription")}
        owner="client"
        scope={localScopeLabel}
        resetAction={
          settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete ? (
            <SettingResetButton
              label={t("confirm.deleteTitle")}
              onClick={() =>
                updateSettings({
                  confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.confirmThreadDelete}
            onCheckedChange={(checked) => updateSettings({ confirmThreadDelete: Boolean(checked) })}
            aria-label={t("confirm.deleteLabel")}
          />
        }
      />

      <SettingsRow
        title={t("confirm.unpinTitle")}
        description={t("confirm.unpinDescription")}
        owner="client"
        scope={localScopeLabel}
        resetAction={
          settings.confirmThreadUnpin !== DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin ? (
            <SettingResetButton
              label={t("confirm.unpinResetName")}
              onClick={() =>
                updateSettings({
                  confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.confirmThreadUnpin}
            onCheckedChange={(checked) => updateSettings({ confirmThreadUnpin: Boolean(checked) })}
            aria-label={t("confirm.unpinLabel")}
          />
        }
      />
    </>
  );
}

/** The release notes, and whether they open on their own after an update. */
function WhatsNewSettings({ scopeLabel }: { readonly scopeLabel: string }) {
  const t = useTranslation(settingsUpdatesMessages);
  const showAfterUpdate = useSettings((settings) => settings.whatsNewAfterUpdate);
  const { updateSettings } = useUpdateSettings();
  return (
    <>
      <SettingsRow
        title={t("whatsNew.title")}
        description={t("whatsNew.description", { app: APP_BASE_NAME, version: APP_VERSION })}
        owner="client"
        scope={scopeLabel}
        control={
          <Button
            size="xs"
            variant="outline"
            onClick={() => openWhatsNewDialog()}
            onPointerEnter={preloadWhatsNewDialog}
            onFocus={preloadWhatsNewDialog}
          >
            {t("whatsNew.open")}
          </Button>
        }
      />
      <SettingsRow
        title={t("whatsNew.afterUpdatesTitle")}
        description={t("whatsNew.afterUpdatesDescription")}
        owner="client"
        scope={scopeLabel}
        resetAction={
          showAfterUpdate !== DEFAULT_UNIFIED_SETTINGS.whatsNewAfterUpdate ? (
            <SettingResetButton
              label={t("whatsNew.afterUpdatesResetName")}
              onClick={() =>
                updateSettings({
                  whatsNewAfterUpdate: DEFAULT_UNIFIED_SETTINGS.whatsNewAfterUpdate,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={showAfterUpdate}
            onCheckedChange={(checked) => updateSettings({ whatsNewAfterUpdate: Boolean(checked) })}
            aria-label={t("whatsNew.afterUpdatesLabel")}
          />
        }
      />
    </>
  );
}

/** Ryco's name, version and source. About & help on the settings page. */
export function AboutSettings({
  includeUpdateTrack,
  children,
}: {
  /** The settings page shows the update track and Nightly under Updates. */
  readonly includeUpdateTrack: boolean;
  readonly children?: ReactNode;
}) {
  const t = useTranslation(settingsUpdatesMessages);
  const isPhoneTier = usePresentationTier() === "phone";
  const editingScope = useSettingsEditingScope();
  const labels = useGeneralScopeLabels();
  return (
    <SettingsSection title={t("about.title")}>
      {editingScope !== "node" && <AboutBrandingHeader />}
      {isElectron && editingScope !== "node" ? (
        <AboutVersionSection scopeLabel={labels.device} includeUpdateTrack={includeUpdateTrack} />
      ) : (
        <SettingsRow
          title={<AboutVersionTitle />}
          description={t("about.currentVersion")}
          owner="client"
          scope={labels.local}
        />
      )}
      {editingScope !== "node" && <WhatsNewSettings scopeLabel={labels.local} />}
      {includeUpdateTrack && isElectron && !isPhoneTier && editingScope !== "node" && (
        <NightlyAppSettings scope={labels.device} />
      )}
      {children}
    </SettingsSection>
  );
}

/** The update track and Ryco Nightly of this desktop app. Updates on the settings page. */
export function DesktopUpdateTrackSettings() {
  const t = useTranslation(settingsUpdatesMessages);
  const labels = useGeneralScopeLabels();
  if (!isElectron) return null;
  return (
    <SettingsSection title={t("about.thisApp")}>
      <UpdateTrackRow scopeLabel={labels.device} />
      <NightlyAppSettings scope={labels.device} />
    </SettingsSection>
  );
}

/** Where the device writes its logs, and a way to open them. */
export function LogsFolderSetting({ title }: { readonly title?: string } = {}) {
  const t = useTranslation(settingsNodeMessages);
  const settingsTarget = useSettingsTarget();
  const nodeScopeLabel = useGeneralScopeLabels().node;
  const [openingPathByTarget, setOpeningPathByTarget] = useState({
    logsDirectory: false,
  });
  const [openPathErrorByTarget, setOpenPathErrorByTarget] = useState<
    Partial<Record<"logsDirectory", string | null>>
  >({});

  const { list } = useLocaleFormatters();
  const availableEditors = useServerAvailableEditors();
  const observability = useServerObservability();
  const logsDirectoryPath = observability?.logsDirectoryPath ?? null;
  const canOpenNodePathLocally = !settingsTarget || settingsTarget.primary;
  const diagnosticsDescription = (() => {
    const exports: string[] = [];
    if (observability?.otlpTracesEnabled && observability.otlpTracesUrl) {
      exports.push(t("logs.tracesTo", { url: observability.otlpTracesUrl }));
    }
    if (observability?.otlpMetricsEnabled && observability.otlpMetricsUrl) {
      exports.push(t("logs.metricsTo", { url: observability.otlpMetricsUrl }));
    }
    const localTraceFile = observability?.localTracingEnabled === true;
    if (exports.length === 0)
      return localTraceFile ? t("logs.localTraceFile") : t("logs.terminalOnly");
    const exported = { exports: list(exports) };
    return localTraceFile
      ? t("logs.localTraceFileExporting", exported)
      : t("logs.terminalOnlyExporting", exported);
  })();

  const openInPreferredEditor = useCallback(
    (target: "logsDirectory", path: string | null, failureMessage: string) => {
      if (!path) return;
      setOpenPathErrorByTarget((existing) => ({ ...existing, [target]: null }));
      setOpeningPathByTarget((existing) => ({ ...existing, [target]: true }));

      const editor = resolveAndPersistPreferredEditor(availableEditors ?? []);
      if (!editor) {
        setOpenPathErrorByTarget((existing) => ({
          ...existing,
          [target]: t("logs.noEditors"),
        }));
        setOpeningPathByTarget((existing) => ({
          ...existing,
          [target]: false,
        }));
        return;
      }

      void ensureLocalApi()
        .shell.openInEditor(path, editor)
        .catch((error) => {
          setOpenPathErrorByTarget((existing) => ({
            ...existing,
            [target]: errorMessage(error, failureMessage),
          }));
        })
        .finally(() => {
          setOpeningPathByTarget((existing) => ({
            ...existing,
            [target]: false,
          }));
        });
    },
    [availableEditors, t],
  );

  const openLogsDirectory = useCallback(() => {
    openInPreferredEditor("logsDirectory", logsDirectoryPath, t("logs.openFailed"));
  }, [logsDirectoryPath, openInPreferredEditor, t]);

  const openDiagnosticsError = openPathErrorByTarget.logsDirectory ?? null;
  const isOpeningLogsDirectory = openingPathByTarget.logsDirectory;

  return (
    <SettingsRow
      title={title ?? t("logs.title")}
      description={diagnosticsDescription}
      owner="node"
      scope={nodeScopeLabel}
      status={
        <>
          <span className="block break-all font-mono text-[11px] text-foreground">
            {logsDirectoryPath ?? t("logs.resolving")}
          </span>
          {openDiagnosticsError ? (
            <span className="mt-1 block text-destructive">{openDiagnosticsError}</span>
          ) : !canOpenNodePathLocally ? (
            <span className="mt-1 block">
              {t("logs.elsewhere", { device: settingsTarget?.nodeLabel ?? "" })}
            </span>
          ) : null}
        </>
      }
      control={
        <Button
          size="xs"
          variant="outline"
          disabled={!canOpenNodePathLocally || !logsDirectoryPath || isOpeningLogsDirectory}
          onClick={openLogsDirectory}
        >
          {isOpeningLogsDirectory ? t("logs.opening") : t("logs.open")}
        </Button>
      }
    />
  );
}

/**
 * The retired General section, for the frozen web phone tier only
 * (`PhoneSettingsSurface`; AGENTS.md: that tier is not extended). The settings
 * page shows these blocks in their new sections instead.
 */
export function GeneralSettingsPanel() {
  const t = useTranslation(settingsMessages);
  const isPhoneTier = usePresentationTier() === "phone";
  const editingScope = useSettingsEditingScope();
  const deviceScopeLabel = useGeneralScopeLabels().device;
  return (
    <SettingsPageContainer>
      <DeviceIdentitySettings />
      <SessionImportSettings />
      <SettingsSection title={t("heading.behavior")} owner="client">
        <OnboardingReplaySetting />
        <TimeFormatSetting />
        <DefaultEditorSetting />
      </SettingsSection>
      {isPhoneTier && <SourceControlPreferences />}
      {!isPhoneTier && <ResponseStreamingSettings />}
      <ProviderUpdateCheckSettings />
      {!isPhoneTier && <AgentProcessPrioritySettings />}
      {!isPhoneTier && <UsageLimitSettings />}
      {!isPhoneTier && <UsagePriceSettings />}
      {!isPhoneTier && editingScope !== "node" && <ComposerSettings />}
      {!isPhoneTier && <ProjectDefaultsSection />}
      {!isPhoneTier && <StorageSettings />}
      <ProjectsAndThreadsSettings />
      <SettingsSection title={t("heading.confirmations")} owner="client">
        {!isPhoneTier && <QuitShortcutSetting />}
        <ThreadConfirmationSettings />
      </SettingsSection>
      {!isPhoneTier && editingScope !== "node" && (
        <ThreadNotificationSettings scope={deviceScopeLabel} />
      )}

      {!isPhoneTier && editingScope !== "node" && (
        <WindowCaptureSettings scope={deviceScopeLabel} />
      )}

      {!isPhoneTier && editingScope !== "node" && <CliCommandSettings scope={deviceScopeLabel} />}

      <AboutSettings includeUpdateTrack>
        <LogsFolderSetting />
      </AboutSettings>
    </SettingsPageContainer>
  );
}

/**
 * Lifecycle suggestions, shared across devices; each device's row is writable while this
 * client may change that device's settings. Data & backup on the settings page.
 */
export function DeviceLifecycleSuggestionSettings() {
  return <LifecycleSuggestionSettings disabled={false} />;
}

export function ArchivedThreadsPanel({
  includeLifecycle = true,
}: {
  /** The settings page shows lifecycle suggestions under Data & backup. */
  readonly includeLifecycle?: boolean;
} = {}) {
  const t = useTranslation(settingsInboxMessages);
  const target = useSettingsTarget();
  const targetAllowsMutation = !target || (target.connected && target.canMutate !== false);
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const threads = useThreadsVisibleWhileSharing(
    useStore(useShallow(selectThreadShellsAcrossEnvironments)),
  );
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const archivedGroups = useMemo(
    () => selectArchivedThreadGroups(projects, threads, target?.environmentId),
    [projects, threads, target?.environmentId],
  );

  const handleArchivedThreadContextMenu = useCallback(
    async (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      mutation: ArchivedThreadMutation,
    ) => {
      if (!mutation.allowed) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: t("archived.readOnlyTitle"),
            description: mutation.reason ?? t("archived.unavailable"),
          }),
        );
        return;
      }
      const api = readLocalApi();
      if (!api) return;
      const clicked = await api.contextMenu.show(
        [
          { id: "unarchive", label: t("archived.unarchive") },
          { id: "delete", label: t("archived.delete"), destructive: true },
        ],
        position,
      );

      if (clicked === "unarchive") {
        try {
          await unarchiveThread(threadRef);
        } catch (error) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("archived.unarchiveFailed"),
              description: errorMessage(error, t("archived.errorOccurred")),
            }),
          );
        }
        return;
      }

      if (clicked === "delete") {
        await confirmAndDeleteThread(threadRef);
      }
    },
    [confirmAndDeleteThread, unarchiveThread, t],
  );

  return (
    <SettingsPageContainer>
      <SettingsNotice tone="info" title={t("retention.title")}>
        {t("retention.archive")} {t("retention.permanentDelete")}
      </SettingsNotice>
      {archivedGroups.length === 0 ? (
        <SettingsSection title={t("archived.title")}>
          <Empty className="min-h-88">
            <EmptyMedia variant="icon">
              <ArchiveIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>{t("archived.emptyTitle")}</EmptyTitle>
              <EmptyDescription>{t("archived.emptyDescription")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </SettingsSection>
      ) : (
        archivedGroups.map((group) => (
          <SettingsSection
            key={group.key}
            title={group.kind === "project" ? group.project.name : CHAT_PROJECT_LABEL}
            icon={
              group.kind === "project" ? (
                <ProjectFavicon
                  environmentId={group.project.environmentId}
                  cwd={group.project.cwd}
                  projectId={group.project.id}
                  customAvatarContentHash={group.project.customAvatarContentHash ?? null}
                />
              ) : (
                <MessageCircleDashedIcon aria-hidden />
              )
            }
          >
            <ArchivedThreadRows
              environmentId={
                group.kind === "project" ? group.project.environmentId : group.environmentId
              }
              threads={group.threads}
              targetAllowsMutation={targetAllowsMutation}
              onOpenMenu={handleArchivedThreadContextMenu}
              onUnarchive={unarchiveThread}
            />
          </SettingsSection>
        ))
      )}
      {includeLifecycle ? <DeviceLifecycleSuggestionSettings /> : null}
    </SettingsPageContainer>
  );
}

interface ArchivedThread {
  readonly id: ScopedThreadRef["threadId"];
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly title: string;
  readonly archivedAt: string | null;
  readonly createdAt: string;
}

/** Whether an archived thread can be changed, and why not. */
interface ArchivedThreadMutation {
  readonly allowed: boolean;
  readonly reason: string | null;
}

/**
 * The rows of one archive section. Its threads live on one node, which decides
 * whether they can be changed: the node's own role and connection, not the
 * selected node's.
 */
function ArchivedThreadRows(props: {
  environmentId: EnvironmentId;
  threads: ReadonlyArray<ArchivedThread>;
  targetAllowsMutation: boolean;
  onOpenMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    mutation: ArchivedThreadMutation,
  ) => Promise<void>;
  onUnarchive: (threadRef: ScopedThreadRef) => Promise<void>;
}) {
  const capability = useHostedRpcCapability(
    ORCHESTRATION_WS_METHODS.dispatchCommand,
    props.environmentId,
  );
  const nodeLabel = useHostedHubStore((state) =>
    hostedSwitchTargetLabel(state, props.environmentId),
  );
  const mutation: ArchivedThreadMutation = {
    allowed: props.targetAllowsMutation && capability.allowed,
    reason: hostedCapabilityCopy(capability, nodeLabel),
  };
  return (
    <>
      {props.threads.map((thread) => (
        <ArchivedThreadRow
          key={thread.id}
          thread={thread}
          mutationAllowed={mutation.allowed}
          mutationReason={mutation.reason}
          onOpenMenu={(threadRef, position) => props.onOpenMenu(threadRef, position, mutation)}
          onUnarchive={props.onUnarchive}
        />
      ))}
    </>
  );
}

/**
 * An archived-thread row. Desktop reaches unarchive/delete via right-click;
 * on the phone tier a long-press presents the same menu through the shared
 * bottom action sheet.
 */
function ArchivedThreadRow(props: {
  thread: ArchivedThread;
  mutationAllowed: boolean;
  mutationReason: string | null;
  onOpenMenu: (threadRef: ScopedThreadRef, position: { x: number; y: number }) => Promise<void>;
  onUnarchive: (threadRef: ScopedThreadRef) => Promise<void>;
}) {
  const { thread, mutationAllowed, mutationReason, onOpenMenu, onUnarchive } = props;
  const t = useTranslation(settingsInboxMessages);
  const { relativeTime } = useLocaleFormatters();
  // Read once per row, like the labels before: archived rows do not tick.
  const [nowMs] = useState(() => Date.now());
  const isPhoneTier = usePresentationTier() === "phone";
  const longPress = useLongPress(
    (point) => {
      void onOpenMenu(scopeThreadRef(thread.environmentId, thread.id), point);
    },
    { disabled: !isPhoneTier },
  );

  return (
    <div
      className="flex items-center justify-between gap-3 border-t border-border/60 px-4 py-3.5 first:border-t-0 sm:px-5"
      {...longPress}
      onContextMenu={(event) => {
        longPress.onContextMenu(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        void onOpenMenu(scopeThreadRef(thread.environmentId, thread.id), {
          x: event.clientX,
          y: event.clientY,
        });
      }}
    >
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-[13px] font-medium text-foreground">{thread.title}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t("archived.dates", {
            archived: relativeTime(thread.archivedAt ?? thread.createdAt, nowMs, "short"),
            created: relativeTime(thread.createdAt, nowMs, "short"),
          })}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="shrink-0"
        disabled={!mutationAllowed}
        title={mutationReason ?? undefined}
        onClick={() =>
          void onUnarchive(scopeThreadRef(thread.environmentId, thread.id)).catch((error) => {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: t("archived.unarchiveFailed"),
                description: errorMessage(error, t("archived.errorOccurred")),
              }),
            );
          })
        }
      >
        <ArchiveX className="size-3.5" />
        <span>{t("archived.unarchive")}</span>
      </Button>
    </div>
  );
}
