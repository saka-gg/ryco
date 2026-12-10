import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX,
  AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX,
  type AgentControlCapability,
  type AgentControlExternalClientKind,
  type AgentControlExternalIntegrationCreateInput,
  type AgentControlExternalIntegrationDetail,
  type AgentControlExternalProjectScope,
  ProjectId,
} from "@ryco/contracts";
import { settingsAgentControlMessages } from "@ryco/client-runtime/i18n/messages/settingsAgentControl";
import { confirmAction } from "../../confirmAction";
import {
  applyExternalIntegrationList,
  applyExternalIntegrationPairing,
  emptyExternalIntegrationSettingsState,
  removeExternalIntegration,
} from "@ryco/client-runtime/state/settings";
import {
  CheckIcon,
  ClipboardIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { type Translator, useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { useSettingsTarget } from "../../settingsTarget";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  SettingsBlock,
  SettingsEmpty,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { retryAgentControlStartup } from "./agentControlStartupRetry";
import { errorMessage } from "~/lib/errorMessage";
import { fromDateTimeLocalInputValue, toDateTimeLocalInputValue } from "~/lib/dateTimeLocal";

type AgentControlTranslator = Translator<typeof settingsAgentControlMessages.source>;

/** Product names of the clients Ryco knows; the generic one is translated. */
const AGENT_CONTROL_CLIENT_NAMES = {
  codex: "Codex",
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
} as const satisfies Record<Exclude<AgentControlExternalClientKind, "generic-mcp">, string>;

const AGENT_CONTROL_CLIENT_KINDS: ReadonlyArray<AgentControlExternalClientKind> = [
  "codex",
  "claude-code",
  "claude-desktop",
  "generic-mcp",
];

function agentControlClientLabel(
  t: AgentControlTranslator,
  kind: AgentControlExternalClientKind,
): string {
  return kind === "generic-mcp" ? t("client.generic-mcp") : AGENT_CONTROL_CLIENT_NAMES[kind];
}

/** The grants the form offers, by their `AGENT_CONTROL_CAPABILITIES` name (the catalog key). */
const CAPABILITY_GRANTS = [
  "externalListProjects",
  "externalCreateTask",
  "externalReadTask",
  "externalReadAutomations",
  "externalManageAutomations",
  "externalReadActivity",
  "externalReadDiagnostics",
  "externalReadThreads",
  "externalReadReviews",
  "externalReadFiles",
  "externalReadWorkspaces",
  "externalControlThreads",
  "externalManageWorkspaces",
  "externalSharedCheckout",
  "externalFullAccess",
] as const satisfies ReadonlyArray<keyof typeof AGENT_CONTROL_CAPABILITIES>;

/** Example ids for the selected-projects field: a format, not prose. */
const PROJECT_IDS_SAMPLE = "project-id-1, project-id-2";

export interface AgentControlIntegrationForm {
  readonly displayName: string;
  readonly clientKind: AgentControlExternalClientKind;
  readonly scopeKind: "all" | "selected";
  readonly projectIds: string;
  readonly capabilities: ReadonlyArray<AgentControlCapability>;
  readonly expiresAt: string;
  readonly rateLimitPerMinute: string;
  readonly activeTaskLimit: string;
}

export const createAgentControlIntegrationForm = (): AgentControlIntegrationForm => ({
  displayName: "",
  clientKind: "codex",
  scopeKind: "all",
  projectIds: "",
  capabilities: [
    AGENT_CONTROL_CAPABILITIES.externalListProjects,
    AGENT_CONTROL_CAPABILITIES.externalCreateTask,
    AGENT_CONTROL_CAPABILITIES.externalReadTask,
  ],
  expiresAt: "",
  rateLimitPerMinute: "60",
  activeTaskLimit: "1",
});

function showFailure(t: AgentControlTranslator, title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: errorMessage(error, t("error.requestFailed")),
    }),
  );
}

function toCommand(command: string, args: ReadonlyArray<string>): string {
  return [command, ...args.map((arg) => JSON.stringify(arg))].join(" ");
}

function statusFor(detail: AgentControlExternalIntegrationDetail): {
  readonly key: "revoked" | "expired" | "paired" | "pairing" | "unpaired";
  readonly variant: "success" | "warning" | "error" | "outline";
} {
  const integration = detail.integration;
  if (integration.revokedAt !== null) return { key: "revoked", variant: "error" };
  if (integration.expiresAt !== null && Date.parse(integration.expiresAt) <= Date.now()) {
    return { key: "expired", variant: "error" };
  }
  if (integration.pairingState === "paired") return { key: "paired", variant: "success" };
  if (integration.pairingState === "pending") return { key: "pairing", variant: "warning" };
  return { key: "unpaired", variant: "outline" };
}

function formFromDetail(
  detail: AgentControlExternalIntegrationDetail,
): AgentControlIntegrationForm {
  const integration = detail.integration;
  return {
    displayName: integration.displayName,
    clientKind: integration.clientKind,
    scopeKind: integration.projectScope.kind,
    projectIds:
      integration.projectScope.kind === "selected"
        ? integration.projectScope.projectIds.join(", ")
        : "",
    capabilities: integration.capabilities,
    expiresAt:
      integration.expiresAt === null ? "" : toDateTimeLocalInputValue(integration.expiresAt),
    rateLimitPerMinute: String(integration.rateLimitPerMinute),
    activeTaskLimit: String(integration.activeTaskLimit),
  };
}

export function parseAgentControlIntegrationForm(
  form: AgentControlIntegrationForm,
  t: AgentControlTranslator,
): AgentControlExternalIntegrationCreateInput {
  const projectIds = form.projectIds
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => ProjectId.make(value));
  const projectScope: AgentControlExternalProjectScope =
    form.scopeKind === "all" ? { kind: "all" } : { kind: "selected", projectIds };
  const rateLimitPerMinute = Number(form.rateLimitPerMinute);
  const activeTaskLimit = Number(form.activeTaskLimit);
  if (!form.displayName.trim()) throw new Error(t("form.nameRequired"));
  if (form.scopeKind === "selected" && projectIds.length === 0) {
    throw new Error(t("form.projectIdsRequired"));
  }
  if (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute < 1) {
    throw new Error(t("form.rateLimitPositive"));
  }
  if (rateLimitPerMinute > AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX) {
    throw new Error(t("form.rateLimitMax", { max: AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX }));
  }
  if (!Number.isInteger(activeTaskLimit) || activeTaskLimit < 1) {
    throw new Error(t("form.activeLimitPositive"));
  }
  if (activeTaskLimit > AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX) {
    throw new Error(
      t("form.activeLimitMax", { max: AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX }),
    );
  }
  return {
    displayName: form.displayName.trim(),
    clientKind: form.clientKind,
    projectScope,
    capabilities: form.capabilities,
    expiresAt: form.expiresAt ? fromDateTimeLocalInputValue(form.expiresAt) : null,
    rateLimitPerMinute,
    activeTaskLimit,
  };
}

export function AgentControlIntegrationFormFields({
  form,
  onChange,
  clientLocked = false,
}: {
  readonly form: AgentControlIntegrationForm;
  readonly onChange: (next: AgentControlIntegrationForm) => void;
  readonly clientLocked?: boolean;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  return (
    <div className="grid gap-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-xs font-medium text-foreground">
          {t("form.displayName")}
          <Input
            value={form.displayName}
            placeholder={t("form.displayNamePlaceholder")}
            onChange={(event) => onChange({ ...form, displayName: event.target.value })}
          />
        </label>
        <div className="grid gap-1.5 text-xs font-medium text-foreground">
          {t("form.client")}
          <SettingsSelect<AgentControlExternalClientKind>
            ariaLabel={t("form.client")}
            width="full"
            value={form.clientKind}
            disabled={clientLocked}
            onValueChange={(clientKind) => onChange({ ...form, clientKind })}
            options={AGENT_CONTROL_CLIENT_KINDS.map((value) => ({
              value,
              label: agentControlClientLabel(t, value),
            }))}
          />
        </div>
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-2 text-xs font-medium text-foreground">{t("form.scope")}</legend>
        <RadioGroup
          value={form.scopeKind}
          onValueChange={(value) =>
            onChange({ ...form, scopeKind: value === "selected" ? "selected" : "all" })
          }
          className="gap-3"
        >
          <label className="flex cursor-pointer items-start gap-2.5 text-[13px] text-foreground">
            <Radio value="all" className="mt-0.5" />
            <span>
              {t("form.scopeAll")}
              <span className="block text-xs text-muted-foreground">
                {t("form.scopeAllDescription")}
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2.5 text-[13px] text-foreground">
            <Radio value="selected" className="mt-0.5" />
            <span className="min-w-0 flex-1">
              {t("form.scopeSelected")}
              <Input
                className="mt-1.5"
                value={form.projectIds}
                disabled={form.scopeKind !== "selected"}
                placeholder={PROJECT_IDS_SAMPLE}
                aria-label={t("form.projectIdsLabel")}
                onChange={(event) => onChange({ ...form, projectIds: event.target.value })}
              />
              <span className="mt-1 block text-xs text-muted-foreground">
                {t("form.projectIdsHelp")}
              </span>
            </span>
          </label>
        </RadioGroup>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-2 text-xs font-medium text-foreground">
          {t("form.capabilities")}
        </legend>
        {CAPABILITY_GRANTS.map((grant) => {
          const capability: AgentControlCapability = AGENT_CONTROL_CAPABILITIES[grant];
          return (
            <label
              key={capability}
              className="flex cursor-pointer items-start gap-2.5 text-[13px] text-foreground"
            >
              <Checkbox
                className="mt-0.5"
                checked={form.capabilities.includes(capability)}
                onCheckedChange={(checked) =>
                  onChange({
                    ...form,
                    capabilities:
                      checked === true
                        ? [...form.capabilities, capability]
                        : form.capabilities.filter((value) => value !== capability),
                  })
                }
              />
              <span>
                {t(`capability.${grant}.label`)}
                <span className="block text-xs text-muted-foreground">
                  {t(`capability.${grant}.description`)}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="grid gap-1.5 text-xs font-medium text-foreground">
          {t("form.expires")}
          <Input
            type="datetime-local"
            value={form.expiresAt}
            onChange={(event) => onChange({ ...form, expiresAt: event.target.value })}
          />
          <span className="font-normal text-muted-foreground">{t("form.expiresHelp")}</span>
        </label>
        <label className="grid gap-1.5 text-xs font-medium text-foreground">
          {t("form.rateLimit")}
          <Input
            type="number"
            min={1}
            max={AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX}
            value={form.rateLimitPerMinute}
            onChange={(event) => onChange({ ...form, rateLimitPerMinute: event.target.value })}
          />
        </label>
        <label className="grid gap-1.5 text-xs font-medium text-foreground">
          {t("form.activeLimit")}
          <Input
            type="number"
            min={1}
            max={AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX}
            value={form.activeTaskLimit}
            onChange={(event) => onChange({ ...form, activeTaskLimit: event.target.value })}
          />
        </label>
      </div>
    </div>
  );
}

function CopyButton({
  copied,
  onClick,
  label,
  iconOnly = false,
}: {
  copied: boolean;
  onClick: () => void;
  label: string;
  iconOnly?: boolean;
}) {
  return (
    <Button
      size={iconOnly ? "icon-xs" : "xs"}
      variant="outline"
      aria-label={iconOnly ? label : undefined}
      onClick={onClick}
    >
      {copied ? <CheckIcon /> : <ClipboardIcon />}
      {iconOnly ? null : label}
    </Button>
  );
}

export function ExternalIntegrationsSettings() {
  const t = useTranslation(settingsAgentControlMessages);
  const formatters = useLocaleFormatters();
  const formatDate = (value: string | null): string =>
    value === null ? t("integration.never") : formatters.date(value, "dateTime");
  const settingsTarget = useSettingsTarget();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = settingsTarget?.environmentId ?? primaryEnvironmentId;
  const [state, setState] = useState(emptyExternalIntegrationSettingsState);
  const [form, setForm] = useState(createAgentControlIntegrationForm);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const api = useMemo(
    () => (environmentId === null ? undefined : readEnvironmentApi(environmentId)?.agentControl),
    [environmentId],
  );

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const result = await retryAgentControlStartup(() => api.listIntegrations());
      setState((current) => applyExternalIntegrationList(current, result));
    } catch (error) {
      showFailure(t, t("integration.toast.loadFailed"), error);
    }
  }, [api, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const copy = useCallback(async (label: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopied(label);
    window.setTimeout(() => setCopied((current) => (current === label ? null : current)), 1_500);
  }, []);

  const create = async () => {
    if (!api) return;
    try {
      setBusyId("new");
      const result = await api.createIntegration(parseAgentControlIntegrationForm(form, t));
      setState((current) => applyExternalIntegrationPairing(current, result));
      setForm(createAgentControlIntegrationForm());
      setCreating(false);
    } catch (error) {
      showFailure(t, t("integration.toast.createFailed"), error);
    } finally {
      setBusyId(null);
    }
  };

  const save = async (detail: AgentControlExternalIntegrationDetail) => {
    if (!api) return;
    try {
      setBusyId(detail.integration.integrationId);
      const values = parseAgentControlIntegrationForm(form, t);
      await api.updateIntegration({
        integrationId: detail.integration.integrationId,
        ...values,
      });
      setEditingId(null);
      await refresh();
    } catch (error) {
      showFailure(t, t("integration.toast.updateFailed"), error);
    } finally {
      setBusyId(null);
    }
  };

  const resume = async (detail: AgentControlExternalIntegrationDetail) => {
    if (!api) return;
    const integrationId = detail.integration.integrationId;
    try {
      setBusyId(integrationId);
      const result = await api.resumeIntegrationPairing({ integrationId });
      setState((current) => applyExternalIntegrationPairing(current, result));
    } catch (error) {
      showFailure(t, t("integration.toast.resumeFailed"), error);
    } finally {
      setBusyId(null);
    }
  };

  const revoke = async (detail: AgentControlExternalIntegrationDetail) => {
    if (!api) return;
    const integrationId = detail.integration.integrationId;
    try {
      setBusyId(integrationId);
      await api.revokeIntegration({ integrationId });
      await refresh();
    } catch (error) {
      showFailure(t, t("integration.toast.revokeFailed"), error);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (detail: AgentControlExternalIntegrationDetail) => {
    if (!api) return;
    const integrationId = detail.integration.integrationId;
    if (
      !(await confirmAction(
        t("integration.deleteConfirm", { name: detail.integration.displayName }),
      ).catch(() => false))
    ) {
      return;
    }
    try {
      setBusyId(integrationId);
      const result = await api.deleteIntegration({ integrationId });
      if (result.deleted) setState((current) => removeExternalIntegration(current, integrationId));
    } catch (error) {
      showFailure(t, t("integration.toast.deleteFailed"), error);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SettingsSection
      data-testid="external-integrations"
      title={t("integration.title")}
      description={t("integration.description")}
      headerAction={
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={t("integration.refreshLabel")}
                  onClick={() => void refresh()}
                >
                  <RefreshCwIcon />
                </Button>
              }
            />
            <TooltipPopup>{t("common.refresh")}</TooltipPopup>
          </Tooltip>
          <Button
            size="xs"
            disabled={!api || !state.topology.available}
            onClick={() => {
              setEditingId(null);
              setForm(createAgentControlIntegrationForm());
              setCreating((value) => !value);
            }}
          >
            <PlusIcon />
            {t("integration.new")}
          </Button>
        </>
      }
    >
      {!state.topology.available ? (
        <SettingsBlock>
          <SettingsNotice tone="warning" title={t("integration.unavailableTitle")}>
            {t("integration.unavailableDetail", {
              reason: state.topology.reason ?? t("topology.unproven"),
            })}
          </SettingsNotice>
        </SettingsBlock>
      ) : null}

      {creating ? (
        <SettingsBlock className="settings-subsections-enter bg-muted/30">
          <AgentControlIntegrationFormFields form={form} onChange={setForm} />
          <div className="mt-5 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" disabled={busyId === "new"} onClick={() => void create()}>
              <KeyRoundIcon />
              {t("integration.createAndPair")}
            </Button>
          </div>
        </SettingsBlock>
      ) : null}

      {state.integrations.length === 0 && !creating ? (
        <SettingsEmpty
          icon={<KeyRoundIcon />}
          title={t("integration.emptyTitle")}
          description={t("integration.emptyDescription")}
          className="py-8"
        />
      ) : null}

      {state.integrations.map((detail) => {
        const integration = detail.integration;
        const status = statusFor(detail);
        const pairingCode = state.pairingCodes[integration.integrationId];
        const pairCommand = toCommand(
          detail.setup.pairCommand.command,
          detail.setup.pairCommand.args,
        );
        const isEditing = editingId === integration.integrationId;
        return (
          <SettingsRow
            key={integration.integrationId}
            title={
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="truncate">{integration.displayName}</span>
                <Badge size="sm" variant={status.variant}>
                  {t(`integration.status.${status.key}`)}
                </Badge>
                <Badge size="sm" variant="outline">
                  {agentControlClientLabel(t, integration.clientKind)}
                </Badge>
              </span>
            }
            description={
              <span className="break-all font-mono text-[11px]">{integration.integrationId}</span>
            }
            control={
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setEditingId(isEditing ? null : integration.integrationId);
                    setForm(formFromDetail(detail));
                  }}
                >
                  {isEditing ? t("integration.closeEditor") : t("common.edit")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={
                    !state.topology.available ||
                    busyId === integration.integrationId ||
                    integration.revokedAt !== null
                  }
                  onClick={() => void resume(detail)}
                >
                  <KeyRoundIcon />
                  {t("integration.pairAgain")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyId === integration.integrationId || integration.revokedAt !== null}
                  onClick={() => void revoke(detail)}
                >
                  {t("integration.revoke")}
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="text-muted-foreground hover:text-destructive-foreground"
                  aria-label={t("integration.deleteLabel", { name: integration.displayName })}
                  disabled={busyId === integration.integrationId}
                  onClick={() => void remove(detail)}
                >
                  <Trash2Icon />
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-4">
              {isEditing ? (
                <div className="settings-subsections-enter grid gap-5 rounded-[min(var(--radius-lg),0.625rem)] bg-muted/40 p-4">
                  <AgentControlIntegrationFormFields form={form} onChange={setForm} />
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      disabled={busyId === integration.integrationId}
                      onClick={() => void save(detail)}
                    >
                      <SaveIcon />
                      {t("integration.saveChanges")}
                    </Button>
                  </div>
                </div>
              ) : (
                <dl className="grid gap-x-6 gap-y-2.5 text-xs sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("integration.scope")}</dt>
                    <dd className="mt-0.5 break-words text-foreground">
                      {integration.projectScope.kind === "all"
                        ? t("form.scopeAll")
                        : integration.projectScope.projectIds.join(", ")}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("integration.limits")}</dt>
                    <dd className="mt-0.5 text-foreground tabular-nums">
                      {t("integration.limitsValue", {
                        rate: integration.rateLimitPerMinute,
                        active: integration.activeTaskCount,
                        max: integration.activeTaskLimit,
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("integration.expiry")}</dt>
                    <dd className="mt-0.5 text-foreground">{formatDate(integration.expiresAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("integration.lastUsed")}</dt>
                    <dd className="mt-0.5 text-foreground">{formatDate(integration.lastUsedAt)}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-muted-foreground">{t("integration.capabilities")}</dt>
                    <dd className="mt-1 flex flex-wrap gap-1">
                      {integration.capabilities.map((capability) => (
                        <Badge key={capability} size="sm" variant="outline">
                          {capability}
                        </Badge>
                      ))}
                    </dd>
                  </div>
                </dl>
              )}

              {integration.pairingState === "pending" ? (
                <div className="grid min-w-0 gap-4 rounded-[min(var(--radius-lg),0.625rem)] bg-muted/40 p-4">
                  <div>
                    <p className="text-[13px] font-medium text-foreground">{t("pairing.title")}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {t("pairing.description", {
                        expires: formatDate(integration.pairingCodeExpiresAt),
                      })}
                    </p>
                  </div>
                  {pairingCode ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <code
                        data-testid="external-pairing-code"
                        className="rounded-[min(var(--radius-md),0.5rem)] bg-background px-3 py-1.5 font-mono text-sm tracking-[0.18em] text-foreground"
                      >
                        {pairingCode}
                      </code>
                      <CopyButton
                        label={t("pairing.copyCode")}
                        copied={copied === `code-${integration.integrationId}`}
                        onClick={() => void copy(`code-${integration.integrationId}`, pairingCode)}
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-warning-foreground">{t("pairing.codeGone")}</p>
                  )}
                  <div className="grid min-w-0 gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      {t("pairing.runCommand")}
                    </span>
                    <div className="flex min-w-0 items-start gap-2">
                      <code className="min-w-0 flex-1 break-all rounded-[min(var(--radius-md),0.5rem)] bg-background px-2.5 py-2 font-mono text-[11px] text-foreground">
                        {pairCommand}
                      </code>
                      <CopyButton
                        iconOnly
                        label={t("pairing.copyCommand")}
                        copied={copied === `pair-${integration.integrationId}`}
                        onClick={() => void copy(`pair-${integration.integrationId}`, pairCommand)}
                      />
                    </div>
                  </div>
                  <div className="grid min-w-0 gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        {t("pairing.configuration")}
                      </span>
                      <CopyButton
                        label={t("pairing.copyConfiguration")}
                        copied={copied === `config-${integration.integrationId}`}
                        onClick={() =>
                          void copy(
                            `config-${integration.integrationId}`,
                            detail.setup.configuration,
                          )
                        }
                      />
                    </div>
                    <pre
                      data-testid="external-mcp-configuration"
                      className="max-h-48 min-w-0 overflow-auto rounded-[min(var(--radius-md),0.5rem)] bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground"
                    >
                      {detail.setup.configuration}
                    </pre>
                  </div>
                </div>
              ) : null}
            </div>
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}
