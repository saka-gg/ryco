import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { WS_METHODS } from "@ryco/contracts";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  INITIAL_MODEL_OPTION_IDS,
  PROJECT_PREFERENCE_ADDED_KEYS,
  PROJECT_PREFERENCE_VALUE_KEYS,
  ProjectId,
  type EffectiveProjectPreferences,
  type ProjectPreferenceKey,
  type ProjectPreferencesPatch,
  type ProjectPreferenceValueKey,
} from "@ryco/contracts";
import { readEffectiveProjectPreferences } from "@ryco/client-runtime/state/settings";
import {
  nodeKeepsProjectPreferences,
  projectPreferenceCanReset,
  projectPreferenceResetValue,
  projectPreferencesWritePatch,
  projectPreferenceSupported,
} from "@ryco/client-runtime/state/settings/projectPreferenceEditing";
import {
  PROJECT_PREFERENCE_FIELDS,
  PROJECT_PREFERENCE_PROJECT_GONE,
  projectPreferenceSourceLabel,
  readProjectPreferenceText,
} from "@ryco/shared/projectPreferences";
import { createModelSelection } from "@ryco/shared/model";
import { useServerConfig, applySettingsUpdated } from "../../rpc/serverState";
import { useSettingsEditingScope, useSettingsTarget } from "../../settingsTarget";
import { isNodeSettingsTargetReadOnly } from "./settingsSections.logic";
import { updateEnvironmentServerSettings } from "../../environments/runtime";
import { ensureEnvironmentApi } from "../../environmentApi";
import { ensureLocalApi } from "../../localApi";
import {
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { DraftInput } from "../ui/draft-input";
import { Button } from "../ui/button";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import { SettingResetButton, SettingsBlock, SettingsNotice, SettingsRow } from "./settingsLayout";
import { SETTINGS_CONTROL_WIDTH } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";
import { errorMessage } from "~/lib/errorMessage";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import { useTranslation } from "../../i18n";

export function ProjectPreferenceSettings({
  projectId,
  projects,
}: {
  readonly projectId: string;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}) {
  const t = useTranslation(settingsProjectsMessages);
  const config = useServerConfig();
  const target = useSettingsTarget();
  const scope = useSettingsEditingScope();
  const environmentId = target?.environmentId ?? config?.environment.environmentId;
  const capability = useHostedRpcCapability(WS_METHODS.serverUpdateSettings, environmentId ?? null);
  const disabled = !capability.allowed || !config || isNodeSettingsTargetReadOnly(scope, target);
  if (config?.environment.capabilities.projectPreferences !== true)
    return (
      <SettingsRow
        title={t("defaults.title")}
        owner="node"
        description={t("defaults.unsupported")}
      />
    );
  return (
    <ProjectPreferenceEditor
      key={environmentId}
      projectId={projectId}
      disabled={disabled}
      projects={projects}
    />
  );
}

function ProjectPreferenceEditor(props: {
  readonly projectId: string;
  readonly disabled: boolean;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}) {
  const t = useTranslation(settingsProjectsMessages);
  const config = useServerConfig();
  const target = useSettingsTarget();
  const projectId = props.projectId;
  const projectMissing = Boolean(
    projectId && !props.projects.some((project) => project.id === projectId),
  );
  const [effective, setEffective] = useState<EffectiveProjectPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    const request = ++generation.current;
    setEffective(null);
    setError(null);
    if (projectMissing) {
      setError(PROJECT_PREFERENCE_PROJECT_GONE);
      return;
    }
    if (!config || props.disabled) return;
    void Promise.resolve()
      .then(() =>
        readEffectiveProjectPreferences({
          api: ensureEnvironmentApi(config.environment.environmentId),
          config,
          ...(projectId ? { projectId: ProjectId.make(projectId) } : {}),
        }),
      )
      .then((result) => {
        if (generation.current === request) setEffective(result);
      })
      .catch((cause) => {
        if (generation.current === request)
          setError(errorMessage(cause, "Could not load project defaults."));
      });
    return () => {
      generation.current++;
    };
  }, [config, projectId, props.disabled, reload, projectMissing]);
  const blocked = props.disabled || projectMissing || saving || effective === null;

  async function save(patch: ProjectPreferencesPatch) {
    if (blocked || !config || !effective) return;
    const request = generation.current;
    setSaving(true);
    setError(null);
    const nodePatch = projectPreferencesWritePatch({ effective, projectId, patch });
    try {
      if (target) await updateEnvironmentServerSettings(target.environmentId, nodePatch);
      else applySettingsUpdated(await ensureLocalApi().server.updateSettings(nodePatch));
      if (generation.current === request) setReload((value) => value + 1);
    } catch (cause) {
      if (generation.current === request) setError(errorMessage(cause, t("defaults.saveFailed")));
    } finally {
      setSaving(false);
    }
  }
  function source(field: ProjectPreferenceKey) {
    return projectPreferenceSourceLabel(effective?.[field]?.source, {
      projectId,
      nodeNoun: "device",
    });
  }
  function reset(field: ProjectPreferenceKey, label: string) {
    if (!projectPreferenceCanReset({ effective, projectId, field })) return null;
    return (
      <SettingResetButton
        label={label}
        tooltip={projectId ? t("common.useDeviceDefault") : t("common.resetToDefault")}
        ariaLabel={projectId ? t("common.useDeviceDefaultFor", { setting: label }) : undefined}
        disabled={blocked}
        onClick={() => void save({ [field]: projectPreferenceResetValue(field, projectId) })}
      />
    );
  }
  function valueRow(key: ProjectPreferenceValueKey) {
    // A key added since effective preferences first existed waits for the node's reply: an older
    // node's reply has no such key, so its row would show while loading and then go.
    if (!effective && PROJECT_PREFERENCE_ADDED_KEYS.includes(key)) return null;
    if (effective && !projectPreferenceSupported(effective, key)) return null;
    const field = PROJECT_PREFERENCE_FIELDS[key];
    if (!projectId && field.nodeDefaultRow === "separate") return null;
    // A device default is shared across devices; a project's override stays on its device.
    if (!projectId) return <SharedNodePreferenceRow key={key} preferenceKey={key} />;
    const value = effective?.[key]?.value;
    const control =
      field.kind === "text" ? (
        <DraftInput
          className={SETTINGS_CONTROL_WIDTH.md}
          value={typeof value === "string" ? value : ""}
          disabled={blocked}
          placeholder={field.placeholder}
          aria-label={field.controlLabel}
          spellCheck={false}
          autoCapitalize="none"
          onCommit={(input) => {
            const next = readProjectPreferenceText(key, input);
            if (next === null) {
              setError(field.invalidMessage);
              return;
            }
            void save({ [key]: next });
          }}
        />
      ) : (
        <SettingsSelect<string>
          ariaLabel={field.controlLabel}
          width="sm"
          // The first option stands in while the effective value loads.
          value={String(
            (field.options.find((option) => option.value === value) ?? field.options[0])?.value,
          )}
          disabled={blocked}
          onValueChange={(id) => {
            const option = field.options.find((candidate) => String(candidate.value) === id);
            if (option) void save({ [key]: option.value });
          }}
          options={field.options.map((option) => ({
            value: String(option.value),
            label: option.label,
          }))}
        />
      );
    return (
      <SettingsRow
        key={key}
        title={field.title}
        owner="node"
        description={field.description}
        status={source(key)}
        resetAction={reset(key, field.resetLabel)}
        control={control}
      />
    );
  }
  const model = effective?.initialModelSelection.value;
  const entries = sortProviderInstanceEntries(
    deriveProviderInstanceEntries(config?.providers ?? []),
  );
  const instance = entries.find((entry) => entry.instanceId === model?.instanceId);
  return (
    <>
      <SettingsRow
        title={t("model.title")}
        owner="node"
        description={t("model.description")}
        status={source("initialModelSelection")}
        resetAction={reset("initialModelSelection", t("model.name"))}
        control={
          model && config ? (
            <div className="flex flex-wrap justify-end gap-2">
              <ProviderModelPicker
                activeInstanceId={model.instanceId}
                model={model.model}
                modelOptions={model.options}
                lockedProvider={null}
                instanceEntries={entries}
                modelOptionsByInstance={getCustomModelOptionsByInstance(
                  { ...DEFAULT_UNIFIED_SETTINGS, ...config.settings },
                  config.providers,
                  model.instanceId,
                  model.model,
                )}
                disabled={blocked}
                triggerVariant="outline"
                onInstanceModelChange={(instanceId, slug, options) =>
                  void save({
                    initialModelSelection: createModelSelection(
                      instanceId,
                      slug,
                      options?.filter((option) =>
                        (INITIAL_MODEL_OPTION_IDS as readonly string[]).includes(option.id),
                      ),
                    ),
                  })
                }
              />
              {instance && (
                <TraitsPicker
                  provider={instance.driverKind}
                  models={instance.models}
                  model={model.model}
                  prompt=""
                  onPromptChange={() => {}}
                  modelOptions={model.options}
                  allowPromptInjectedEffort={false}
                  hideAgent
                  disabled={blocked}
                  triggerVariant="outline"
                  onModelOptionsChange={(options) =>
                    void save({
                      initialModelSelection: createModelSelection(
                        model.instanceId,
                        model.model,
                        options,
                      ),
                    })
                  }
                />
              )}
            </div>
          ) : null
        }
      />
      {PROJECT_PREFERENCE_VALUE_KEYS.map(valueRow)}
      {error ? (
        <SettingsBlock>
          <SettingsNotice
            tone="error"
            action={
              <Button variant="outline" size="xs" onClick={() => setReload((value) => value + 1)}>
                {t("defaults.reload")}
              </Button>
            }
          >
            {error}
          </SettingsNotice>
        </SettingsBlock>
      ) : saving ? (
        <SettingsBlock role="status" className="py-2.5 text-xs text-muted-foreground">
          {t("common.saving")}
        </SettingsBlock>
      ) : null}
    </>
  );
}

/**
 * A node default a project may override, as a shared device setting: every device's value on
 * the settings page, written through the sharing commands.
 */
function SharedNodePreferenceRow({
  preferenceKey: key,
}: {
  readonly preferenceKey: ProjectPreferenceValueKey;
}) {
  const field = PROJECT_PREFERENCE_FIELDS[key];
  const [error, setError] = useState<string | null>(null);
  return (
    <SharedSettingRow
      settingKey={key}
      title={field.title}
      description={field.description}
      status={
        error ? (
          <span role="alert" className="text-destructive-foreground">
            {error}
          </span>
        ) : undefined
      }
      knowsSetting={nodeKeepsProjectPreferences}
      unknownSettingStatus="Update this device's Ryco server to configure inherited project defaults."
      defaultValue={DEFAULT_UNIFIED_SETTINGS[key] as never}
      resetLabel={field.resetLabel}
      render={(control) =>
        field.kind === "text" ? (
          <DraftInput
            className={SETTINGS_CONTROL_WIDTH.md}
            value={typeof control.value === "string" ? control.value : ""}
            disabled={control.disabled}
            placeholder={field.placeholder}
            aria-label={sharedControlLabel(field.controlLabel, control)}
            spellCheck={false}
            autoCapitalize="none"
            onCommit={(input) => {
              const next = readProjectPreferenceText(key, input);
              if (next === null) {
                setError(field.invalidMessage);
                return;
              }
              setError(null);
              control.onChange(next as never);
            }}
          />
        ) : (
          <SettingsSelect<string>
            ariaLabel={sharedControlLabel(field.controlLabel, control)}
            width="sm"
            value={String(
              (field.options.find((option) => option.value === control.value) ?? field.options[0])
                ?.value,
            )}
            disabled={control.disabled}
            onValueChange={(id) => {
              const option = field.options.find((candidate) => String(candidate.value) === id);
              if (option) control.onChange(option.value as never);
            }}
            options={field.options.map((option) => ({
              value: String(option.value),
              label: option.label,
            }))}
          />
        )
      }
    />
  );
}
