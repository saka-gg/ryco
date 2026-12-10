import { LoaderIcon, PlusIcon, SaveIcon, ServerIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import {
  WS_METHODS,
  type AgentMcpServerConfig,
  type ServerSettingsPatch,
  type ProviderDriverKind,
  type ServerConfig,
} from "@ryco/contracts";
import {
  AGENT_TOOLS_DRIVER_SUPPORT,
  agentMcpServerSummary,
  resolveAgentSkill,
  resolveAgentTools,
} from "@ryco/shared/agentTools";
import { agentToolsSupported } from "@ryco/client-runtime/state/composer";
import { settingsAgentControlMessages } from "@ryco/client-runtime/i18n/messages/settingsAgentControl";
import {
  agentMcpServerConfigFromForm,
  agentMcpServerEnabledPatch,
  agentMcpServerFormFromConfig,
  agentMcpServerRemovePatch,
  agentMcpServerUpsertPatch,
  agentMcpVariableHint,
  blankAgentMcpVariableDraft,
  disabledSkillsWith,
  emptyAgentMcpServerForm,
  projectAgentToolPatch,
  withAgentMcpVariableValue,
  type AgentMcpServerForm,
  type AgentMcpVariableDraft,
  type AgentMcpVariableKind,
} from "@ryco/client-runtime/state/settings/agentMcpServers";

import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { updateEnvironmentServerSettings } from "../../environments/runtime";
import { type Translator, useTranslation } from "../../i18n";
import { ensureLocalApi } from "../../localApi";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { applySettingsUpdated, useServerConfig } from "../../rpc/serverState";
import { useSettingsEditingScope, useSettingsTarget } from "../../settingsTarget";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { FieldLabel, TextareaHelp, TransportToggle } from "./mcpServerFormFields";
import { getDriverOption } from "./providerDriverMeta";
import { isNodeSettingsTargetReadOnly } from "./settingsSections.logic";
import {
  SettingsBlock,
  SettingsEmpty,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { errorMessage } from "~/lib/errorMessage";

type AgentControlTranslator = Translator<typeof settingsAgentControlMessages.source>;

/** Sample values the server form shows: environment references, commands and URLs, not prose. */
const SAMPLES = {
  envReference: "${GITHUB_TOKEN}",
  envName: "GITHUB_TOKEN",
  headerName: "Authorization",
  headerValue: "Bearer ${GITHUB_TOKEN}",
  name: "github",
  command: "npx",
  args: "-y\n@modelcontextprotocol/server-github",
  url: "https://mcp.example.com/mcp",
} as const;

/** Notes for the drivers `AGENT_TOOLS_DRIVER_SUPPORT` explains; others keep its English note. */
const DRIVER_NOTES = [
  "cursor",
  "acpRegistry",
  "opencode",
  "grok",
  "antigravity",
  "devin",
  "pi",
] as const;

function driverNoteKey(driver: string) {
  const known = DRIVER_NOTES.find((entry) => entry === driver);
  return known === undefined ? null : (`support.note.${known}` as const);
}

function showErrorToast(t: AgentControlTranslator, title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: errorMessage(error, t("error.unknown")),
    }),
  );
}

/** Writes a settings patch to the settings page's node (or the local one). */
function useNodeSettingsWriter(): {
  readonly config: ServerConfig | null;
  readonly supported: boolean;
  readonly disabled: boolean;
  readonly write: (patch: ServerSettingsPatch) => Promise<void>;
} {
  const config = useServerConfig();
  const target = useSettingsTarget();
  const scope = useSettingsEditingScope();
  const environmentId = target?.environmentId ?? config?.environment.environmentId ?? null;
  const capability = useHostedRpcCapability(WS_METHODS.serverUpdateSettings, environmentId);
  const supported = agentToolsSupported(config);
  return {
    config,
    supported,
    disabled:
      !supported || !capability.allowed || !config || isNodeSettingsTargetReadOnly(scope, target),
    write: async (patch) => {
      if (target) await updateEnvironmentServerSettings(target.environmentId, patch);
      else applySettingsUpdated(await ensureLocalApi().server.updateSettings(patch));
    },
  };
}

function driverLabel(driver: ProviderDriverKind): string {
  return getDriverOption(driver)?.label ?? formatProviderDriverKindLabel(driver);
}

// ── Variable editor ──────────────────────────────────────────────────

function VariableRows(props: {
  readonly kind: AgentMcpVariableKind;
  readonly rows: ReadonlyArray<AgentMcpVariableDraft>;
  readonly onChange: (rows: ReadonlyArray<AgentMcpVariableDraft>) => void;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  const env = props.kind === "env";
  const label = env ? t("tools.envTitle") : t("tools.headersTitle");
  const edit = (id: string, change: (row: AgentMcpVariableDraft) => AgentMcpVariableDraft) =>
    props.onChange(props.rows.map((row) => (row.id === id ? change(row) : row)));
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-foreground/80">{label}</span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => props.onChange([...props.rows, blankAgentMcpVariableDraft()])}
        >
          <PlusIcon />
          {t("tools.addVariable")}
        </Button>
      </div>
      {props.rows.map((row, index) => {
        const hint = agentMcpVariableHint(row);
        return (
          <div
            key={row.id}
            className="grid gap-2 rounded-md border border-border/70 bg-muted/20 p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto_auto] sm:items-center"
          >
            <Input
              value={row.name}
              onChange={(event) =>
                edit(row.id, (current) => ({ ...current, name: event.target.value }))
              }
              placeholder={env ? SAMPLES.envName : SAMPLES.headerName}
              autoComplete="off"
              spellCheck={false}
              aria-label={
                env
                  ? t("tools.envNameLabel", { index: index + 1 })
                  : t("tools.headerNameLabel", { index: index + 1 })
              }
            />
            <Input
              value={row.valueRedacted ? "" : row.value}
              onChange={(event) =>
                edit(row.id, (current) => withAgentMcpVariableValue(current, event.target.value))
              }
              type={row.sensitive ? "password" : undefined}
              autoComplete="off"
              placeholder={
                row.valueRedacted
                  ? t("tools.storedSecretPlaceholder")
                  : env
                    ? SAMPLES.envReference
                    : SAMPLES.headerValue
              }
              spellCheck={false}
              aria-label={
                env
                  ? t("tools.envValueLabel", { index: index + 1 })
                  : t("tools.headerValueLabel", { index: index + 1 })
              }
            />
            <label className="inline-flex h-8 items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="size-3.5"
                checked={row.sensitive}
                onChange={(event) => {
                  const sensitive = event.currentTarget.checked;
                  edit(row.id, (current) => ({ ...current, sensitive }));
                }}
              />
              {t("tools.sensitive")}
            </label>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="size-8 justify-self-start text-muted-foreground hover:text-destructive sm:justify-self-end"
              onClick={() => props.onChange(props.rows.filter((entry) => entry.id !== row.id))}
              aria-label={
                env
                  ? t("tools.removeEnv", { name: row.name || index + 1 })
                  : t("tools.removeHeader", { name: row.name || index + 1 })
              }
            >
              <XIcon className="size-3.5" />
            </Button>
            {hint ? <p className="text-xs text-warning sm:col-span-4">{hint}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

// ── Server dialog ────────────────────────────────────────────────────

function AgentMcpServerDialog(props: {
  readonly open: boolean;
  /** The server being edited; null adds one. */
  readonly editing: { readonly name: string; readonly config: AgentMcpServerConfig } | null;
  readonly existingNames: ReadonlyArray<string>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (name: string, config: AgentMcpServerConfig) => Promise<void>;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  const { open, editing } = props;
  const [form, setForm] = useState<AgentMcpServerForm>(() => emptyAgentMcpServerForm());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(
      editing
        ? agentMcpServerFormFromConfig(editing.name, editing.config)
        : emptyAgentMcpServerForm(),
    );
    setError(null);
  }, [open, editing]);

  const setField = <K extends keyof AgentMcpServerForm>(key: K, value: AgentMcpServerForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    const result = agentMcpServerConfigFromForm(form, {
      existingNames: props.existingNames,
      editing: editing !== null,
    });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSaving(true);
    try {
      await props.onSubmit(result.name, result.config);
      props.onOpenChange(false);
    } catch (cause) {
      setError(errorMessage(cause, t("tools.saveFailed")));
    }
    setSaving(false);
  };

  return (
    <Dialog open={open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-2xl" bottomStickOnMobile={false}>
        <DialogHeader>
          <DialogTitle>
            {editing ? t("tools.dialogEditTitle") : t("tools.dialogAddTitle")}
          </DialogTitle>
          <DialogDescription>{t("tools.dialogDescription")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
            <FieldLabel label={t("tools.fieldName")}>
              <Input
                value={form.name}
                disabled={editing !== null}
                onChange={(event) => setField("name", event.target.value)}
                placeholder={SAMPLES.name}
                spellCheck={false}
              />
            </FieldLabel>
            <FieldLabel label={t("tools.fieldTransport")}>
              <TransportToggle
                value={form.transport}
                onChange={(value) => setField("transport", value)}
              />
            </FieldLabel>
          </div>
          {form.transport === "stdio" ? (
            <div className="grid gap-4">
              <FieldLabel label={t("tools.fieldCommand")}>
                <Input
                  value={form.command}
                  onChange={(event) => setField("command", event.target.value)}
                  placeholder={SAMPLES.command}
                  spellCheck={false}
                />
              </FieldLabel>
              <FieldLabel label={t("tools.fieldArgs")}>
                <Textarea
                  value={form.argsText}
                  onChange={(event) => setField("argsText", event.target.value)}
                  placeholder={SAMPLES.args}
                  spellCheck={false}
                />
                <TextareaHelp>{t("tools.fieldArgsHelp")}</TextareaHelp>
              </FieldLabel>
              <VariableRows kind="env" rows={form.env} onChange={(rows) => setField("env", rows)} />
            </div>
          ) : (
            <div className="grid gap-4">
              <FieldLabel label={t("tools.fieldUrl")}>
                <Input
                  value={form.url}
                  onChange={(event) => setField("url", event.target.value)}
                  placeholder={SAMPLES.url}
                  spellCheck={false}
                />
              </FieldLabel>
              <VariableRows
                kind="headers"
                rows={form.headers}
                onChange={(rows) => setField("headers", rows)}
              />
            </div>
          )}
          <TextareaHelp>
            {t("tools.envReferenceHint", { example: SAMPLES.envReference })}
          </TextareaHelp>
          <label className="flex items-center gap-2 border-t pt-4 text-xs font-medium text-foreground/80">
            <Switch
              checked={form.enabled}
              onCheckedChange={(value) => setField("enabled", Boolean(value))}
            />
            {t("tools.onForNewThreads")}
          </label>
          {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => props.onOpenChange(false)} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {saving ? <LoaderIcon className="animate-spin" /> : <SaveIcon />}
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

// ── Settings page sections ───────────────────────────────────────────

/**
 * Settings → MCP servers: Ryco's own servers (added to every thread whose provider takes them
 * per session), the skills hidden from agents, and which providers apply them. Separate from
 * each provider's own servers, which the section below manages.
 */
export function AgentToolsSettings() {
  const t = useTranslation(settingsAgentControlMessages);
  const { config, supported, disabled, write } = useNodeSettingsWriter();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<{
    readonly name: string;
    readonly config: AgentMcpServerConfig;
  } | null>(null);
  const [mutatingName, setMutatingName] = useState<string | null>(null);

  const servers = useMemo(
    () => (config ? resolveAgentTools(config.settings, null, undefined).mcpServers : []),
    [config],
  );

  if (!supported) {
    return (
      <SettingsSection
        title={t("tools.title")}
        owner="node"
        description={t("tools.descriptionShort")}
      >
        <SettingsRow
          title={t("tools.unsupportedTitle")}
          description={t("tools.unsupportedDescription")}
        />
      </SettingsSection>
    );
  }

  const run = async (name: string, title: string, patch: ServerSettingsPatch) => {
    setMutatingName(name);
    try {
      await write(patch);
    } catch (cause) {
      showErrorToast(t, title, cause);
    }
    setMutatingName(null);
  };

  const remove = async (name: string) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(t("tools.removeConfirm", { name }));
    if (!confirmed) return;
    await run(name, t("tools.removeFailed"), agentMcpServerRemovePatch(name));
  };

  const openAdd = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  return (
    <>
      <SettingsSection
        title={t("tools.title")}
        owner="node"
        description={t("tools.description")}
        headerAction={
          <Button size="xs" disabled={disabled} onClick={openAdd}>
            <PlusIcon />
            {t("tools.add")}
          </Button>
        }
      >
        {servers.length === 0 ? (
          <SettingsEmpty
            icon={<ServerIcon />}
            title={t("tools.emptyTitle")}
            description={t("tools.emptyDescription")}
          />
        ) : (
          servers.map((server) => (
            <SettingsRow
              key={server.name}
              title={<span className="font-mono">{server.name}</span>}
              description={
                <span
                  className="block truncate font-mono text-[11px]"
                  title={agentMcpServerSummary(server.config.transport)}
                >
                  {agentMcpServerSummary(server.config.transport)}
                </span>
              }
              control={
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={disabled || mutatingName === server.name}
                    onClick={() => {
                      setEditing({ name: server.name, config: server.config });
                      setDialogOpen(true);
                    }}
                  >
                    {t("common.edit")}
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground hover:text-destructive-foreground"
                    disabled={disabled || mutatingName === server.name}
                    onClick={() => void remove(server.name)}
                    aria-label={t("tools.removeLabel", { name: server.name })}
                  >
                    <Trash2Icon />
                  </Button>
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Switch
                      checked={server.settingsEnabled}
                      disabled={disabled || mutatingName === server.name}
                      onCheckedChange={(checked) =>
                        void run(
                          server.name,
                          t("tools.updateFailed"),
                          agentMcpServerEnabledPatch(server.name, server.config, Boolean(checked)),
                        )
                      }
                      aria-label={t("tools.onLabel", { name: server.name })}
                    />
                    {t("tools.onForNewThreads")}
                  </label>
                </>
              }
            />
          ))
        )}
      </SettingsSection>

      <DisabledSkillsSection config={config} disabled={disabled} write={write} />

      <AgentToolsDriverSupportSection />

      <AgentMcpServerDialog
        open={dialogOpen}
        editing={editing}
        existingNames={servers.map((server) => server.name)}
        onOpenChange={setDialogOpen}
        onSubmit={(name, serverConfig) => write(agentMcpServerUpsertPatch(name, serverConfig))}
      />
    </>
  );
}

function DisabledSkillsSection(props: {
  readonly config: ServerConfig | null;
  readonly disabled: boolean;
  readonly write: (patch: ServerSettingsPatch) => Promise<void>;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  const listId = useId();
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const disabledSkills = props.config?.settings.disabledSkills ?? [];
  // Names the providers report, offered while typing.
  const suggestions = useMemo(() => {
    const names = new Set<string>();
    for (const provider of props.config?.providers ?? []) {
      for (const skill of provider.skills) names.add(skill.name);
    }
    return [...names].toSorted((left, right) => left.localeCompare(right));
  }, [props.config?.providers]);

  const save = async (name: string, hidden: boolean) => {
    setSaving(true);
    try {
      await props.write({ disabledSkills: disabledSkillsWith(disabledSkills, name, hidden) });
      if (hidden) setDraft("");
    } catch (cause) {
      showErrorToast(t, t("skills.updateFailed"), cause);
    }
    setSaving(false);
  };

  const blocked = props.disabled || saving;
  return (
    <SettingsSection title={t("skills.title")} owner="node" description={t("skills.description")}>
      {disabledSkills.map((name) => (
        <SettingsRow
          key={name}
          title={<span className="font-mono">{name}</span>}
          control={
            <Button
              size="xs"
              variant="ghost"
              disabled={blocked}
              onClick={() => void save(name, false)}
              aria-label={t("skills.showAgainLabel", { name })}
            >
              <XIcon />
              {t("skills.showAgain")}
            </Button>
          }
        />
      ))}
      <SettingsBlock>
        <form
          className="flex min-w-0 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim()) void save(draft, true);
          }}
        >
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("skills.placeholder")}
            list={listId}
            disabled={blocked}
            spellCheck={false}
            aria-label={t("skills.inputLabel")}
          />
          <datalist id={listId}>
            {suggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <Button type="submit" size="sm" variant="outline" disabled={blocked || !draft.trim()}>
            {t("skills.hide")}
          </Button>
        </form>
      </SettingsBlock>
    </SettingsSection>
  );
}

/** Which providers apply Ryco's servers and skill switches per thread, and why not. */
function AgentToolsDriverSupportSection() {
  const t = useTranslation(settingsAgentControlMessages);
  const scopeLabel = (scope: "session" | "unsupported") =>
    scope === "session" ? t("support.session") : t("support.unsupported");
  return (
    <SettingsSection title={t("support.title")} owner="node" description={t("support.description")}>
      {AGENT_TOOLS_DRIVER_SUPPORT.map((support) => {
        const noteKey = driverNoteKey(support.driver);
        return (
          <SettingsRow
            key={support.driver}
            title={driverLabel(support.driver)}
            description={noteKey ? t(noteKey) : support.note}
            control={
              <>
                <Badge size="sm" variant={support.mcpServers === "session" ? "success" : "outline"}>
                  {support.stdioOnly
                    ? t("support.serversCommandsOnly", { scope: scopeLabel(support.mcpServers) })
                    : t("support.servers", { scope: scopeLabel(support.mcpServers) })}
                </Badge>
                <Badge size="sm" variant={support.skills === "session" ? "success" : "outline"}>
                  {t("support.skills", { scope: scopeLabel(support.skills) })}
                </Badge>
              </>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

// ── Per project ──────────────────────────────────────────────────────

/**
 * A project's switches over the device's Ryco servers and hidden skills: what new threads in
 * the project start with. A switch equal to the device setting is not stored, so the project
 * follows the device again.
 */
export function ProjectAgentToolsSettings(props: {
  readonly projectId: string;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}) {
  const t = useTranslation(settingsAgentControlMessages);
  const { config, supported, disabled, write } = useNodeSettingsWriter();
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const projectMissing = !props.projects.some((project) => project.id === props.projectId);
  if (!supported || !config) {
    return (
      <SettingsRow
        title={t("tools.unsupportedTitle")}
        owner="node"
        description={t("project.unsupportedDescription")}
      />
    );
  }
  const settings = config.settings;
  const servers = resolveAgentTools(settings, props.projectId, undefined).mcpServers;
  // Skills the device hides or the project switches, each once.
  const skillNames = [
    ...new Map(
      [
        ...settings.disabledSkills,
        ...Object.keys(settings.projectAgentTools[props.projectId]?.skills ?? {}),
      ].map((name) => [name.toLowerCase(), name] as const),
    ).values(),
  ].toSorted((left, right) => left.localeCompare(right));
  if (servers.length === 0 && skillNames.length === 0) {
    return (
      <SettingsRow
        title={t("tools.unsupportedTitle")}
        owner="node"
        description={t("project.emptyDescription")}
      />
    );
  }

  const blocked = disabled || projectMissing || saving !== null;
  const toggle = async (
    kind: "mcpServers" | "skills",
    name: string,
    on: boolean,
    settingsOn: boolean,
  ) => {
    setSaving(`${kind}:${name}`);
    setError(null);
    try {
      await write(
        projectAgentToolPatch({ settings, projectId: props.projectId, kind, name, on, settingsOn }),
      );
    } catch (cause) {
      setError(errorMessage(cause, t("project.saveFailed")));
    }
    setSaving(null);
  };
  const inheritStatus = (settingsOn: boolean, defaultOn: boolean) =>
    settingsOn === defaultOn
      ? t(settingsOn ? "project.followsOn" : "project.followsOff")
      : t(defaultOn ? "project.onDeviceOff" : "project.offDeviceOn");

  return (
    <>
      {error ? (
        <SettingsBlock>
          <SettingsNotice tone="error">{error}</SettingsNotice>
        </SettingsBlock>
      ) : null}
      {servers.map((server) => (
        <SettingsRow
          key={`server:${server.name}`}
          title={
            <span>
              {t.rich("project.serverTitle", {
                name: (
                  <span key="name" className="font-mono">
                    {server.name}
                  </span>
                ),
              })}
            </span>
          }
          owner="node"
          description={inheritStatus(server.settingsEnabled, server.defaultEnabled)}
          control={
            <Switch
              checked={server.defaultEnabled}
              disabled={blocked}
              onCheckedChange={(checked) =>
                void toggle("mcpServers", server.name, Boolean(checked), server.settingsEnabled)
              }
              aria-label={t("project.serverLabel", { name: server.name })}
            />
          }
        />
      ))}
      {skillNames.map((name) => {
        const state = resolveAgentSkill(settings, props.projectId, undefined, name);
        return (
          <SettingsRow
            key={`skill:${name.toLowerCase()}`}
            title={
              <span>
                {t.rich("project.skillTitle", {
                  name: (
                    <span key="name" className="font-mono">
                      {name}
                    </span>
                  ),
                })}
              </span>
            }
            owner="node"
            description={inheritStatus(state.settingsEnabled, state.defaultEnabled)}
            control={
              <Switch
                checked={state.defaultEnabled}
                disabled={blocked}
                onCheckedChange={(checked) =>
                  void toggle("skills", name, Boolean(checked), state.settingsEnabled)
                }
                aria-label={t("project.skillLabel", { name })}
              />
            }
          />
        );
      })}
    </>
  );
}
