import {
  CheckCircle2Icon,
  ChevronDownIcon,
  Globe2Icon,
  LoaderIcon,
  LogInIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  ServerIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type EnvironmentApi,
  McpServerName,
  McpWorkspaceId,
  type McpListServersResult,
  type McpListWorkspacesResult,
  type McpProviderCapabilities,
  type McpProviderSupport,
  type McpServer,
  type McpWorkspace,
} from "@ryco/contracts";
import { settingsPluginsMessages } from "@ryco/client-runtime/i18n/messages/settingsPlugins";

import { cn } from "../../lib/utils";
import { readEnvironmentApi } from "../../environmentApi";
import { type Translator, useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { ensureLocalApi } from "../../localApi";
import { useSettingsTarget } from "../../settingsTarget";
import {
  configFromMcpServerForm,
  createEmptyMcpServerForm,
  formFromMcpServer,
  isMcpServerWritable,
  mcpProviderSupportStatus,
  mcpServerStatus,
  secretMutationsFromMcpServerForm,
  summarizeMcpServerConnection,
  validateMcpServerForm,
  type McpServerFormState,
} from "@ryco/client-runtime/state/settings/mcpServers";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { Badge } from "../ui/badge";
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
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { getDriverOption } from "./providerDriverMeta";
import { AgentToolsSettings } from "./AgentToolsSettings";
import { FieldLabel, TextareaHelp, TransportToggle } from "./mcpServerFormFields";
import {
  SETTINGS_INSET_CLASS,
  SettingsBlock,
  SettingsEmpty,
  SettingsNotice,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { errorMessage } from "~/lib/errorMessage";

type McpApi = NonNullable<EnvironmentApi["mcp"]>;
type PluginsTranslator = Translator<typeof settingsPluginsMessages.source>;
const EMPTY_WORKSPACES: readonly McpWorkspace[] = [];
const EMPTY_PROVIDERS: readonly McpProviderSupport[] = [];

/** Example values the form shows as placeholders: commands, names and env vars, not prose. */
const FORM_SAMPLES = {
  name: "github",
  command: "npx",
  args: "-y\n@modelcontextprotocol/server-filesystem\n/tmp/project",
  url: "https://mcp.example.com/mcp",
  bearerTokenEnvVar: "MCP_TOKEN",
  httpHeaders: "X-Client=ryco",
  envHttpHeaders: "Authorization=GITHUB_TOKEN",
  env: "API_BASE=https://example.com",
  envVars: "GITHUB_TOKEN\nSENTRY_AUTH_TOKEN",
} as const;

function requireMcpApi(api: McpApi | undefined, t: PluginsTranslator): McpApi {
  if (!api) {
    throw new Error(t("mcp.unavailable"));
  }
  return api;
}

function showErrorToast(t: PluginsTranslator, title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: errorMessage(error, t("error.unknown")),
    }),
  );
}

/** The catalog key of a server's status; mirrors `mcpServerStatus`, which picks the tone. */
function mcpServerStatusKey(server: McpServer) {
  if (server.startupStatus === "disabled") return "serverStatus.disabled";
  if (server.startupStatus === "failed") return "serverStatus.failed";
  if (server.authStatus === "notLoggedIn") return "serverStatus.loginNeeded";
  if (server.startupStatus === "ready") return "serverStatus.ready";
  return "serverStatus.unknown";
}

const AUTH_STATUS_KEYS = {
  unsupported: null,
  notLoggedIn: "auth.notLoggedIn",
  bearerToken: "auth.bearerToken",
  oAuth: "auth.oAuth",
  unknown: null,
} as const satisfies Record<McpServer["authStatus"], string | null>;

/** What the agent's MCP surface cannot do, for a quiet line under the workspace. */
function mcpWorkspaceLimitLabels(
  t: PluginsTranslator,
  workspace: McpWorkspace,
  providerName: string,
): string[] {
  return [
    workspace.capabilities.health !== "available"
      ? t("limits.noHealth", { provider: providerName })
      : null,
    workspace.capabilities.inventory !== "available" ? t("limits.noInventory") : null,
    workspace.capabilities.enableDisable !== "available" ? t("limits.noToggle") : null,
  ].filter((entry): entry is string => entry !== null);
}

function providerDisplayName(provider: McpProviderSupport): string {
  return (
    provider.displayName ??
    getDriverOption(provider.driver)?.label ??
    formatProviderDriverKindLabel(provider.driver)
  );
}

function workspaceProviderDisplayName(workspace: McpWorkspace): string {
  return (
    workspace.providerDisplayName ??
    getDriverOption(workspace.driver)?.label ??
    formatProviderDriverKindLabel(workspace.driver)
  );
}

function McpServerDialog({
  open,
  server,
  providerName,
  onOpenChange,
  onSubmit,
}: {
  readonly open: boolean;
  readonly server: McpServer | null;
  readonly providerName: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (form: McpServerFormState) => Promise<void>;
}) {
  const t = useTranslation(settingsPluginsMessages);
  const [form, setForm] = useState<McpServerFormState>(() => createEmptyMcpServerForm());
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editing = server !== null;
  // The dialog folds into the card of the server it just saved.
  const savedServerNameRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    savedServerNameRef.current = null;
    setForm(server ? formFromMcpServer(server) : createEmptyMcpServerForm());
    setValidationError(null);
  }, [open, server]);

  const setField = <K extends keyof McpServerFormState>(key: K, value: McpServerFormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const submit = async () => {
    const error = validateMcpServerForm(form);
    if (error) {
      setValidationError(error);
      return;
    }
    setSaving(true);
    try {
      await onSubmit(form);
      savedServerNameRef.current = form.name.trim();
      onOpenChange(false);
    } catch (cause) {
      showErrorToast(t, t("toast.saveFailed"), cause);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        className="max-w-2xl"
        bottomStickOnMobile={false}
        morph={{
          target: (origin) => {
            const saved = savedServerNameRef.current;
            if (!saved) return origin;
            return (
              document.querySelector<HTMLElement>(`[data-mcp-server="${CSS.escape(saved)}"]`) ??
              origin
            );
          },
        }}
      >
        <DialogHeader>
          <DialogTitle>{editing ? t("dialog.editTitle") : t("dialog.addTitle")}</DialogTitle>
          <DialogDescription>
            {t("dialog.description", { provider: providerName })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
            <FieldLabel label={t("field.name")}>
              <Input
                value={form.name}
                disabled={editing}
                onChange={(event) => setField("name", event.target.value)}
                placeholder={FORM_SAMPLES.name}
                spellCheck={false}
              />
            </FieldLabel>
            <FieldLabel label={t("field.transport")}>
              <TransportToggle
                value={form.transport}
                onChange={(value) => setField("transport", value)}
              />
            </FieldLabel>
          </div>

          {form.transport === "stdio" ? (
            <div className="grid gap-4">
              <FieldLabel label={t("field.command")}>
                <Input
                  value={form.command}
                  onChange={(event) => setField("command", event.target.value)}
                  placeholder={FORM_SAMPLES.command}
                  spellCheck={false}
                />
              </FieldLabel>
              <FieldLabel label={t("field.args")}>
                <Textarea
                  value={form.argsText}
                  onChange={(event) => setField("argsText", event.target.value)}
                  placeholder={FORM_SAMPLES.args}
                  spellCheck={false}
                />
                <TextareaHelp>{t("field.argsHelp")}</TextareaHelp>
              </FieldLabel>
              <FieldLabel label={t("field.cwd")}>
                <Input
                  value={form.cwd}
                  onChange={(event) => setField("cwd", event.target.value)}
                  placeholder={t("field.cwdPlaceholder")}
                  spellCheck={false}
                />
              </FieldLabel>
            </div>
          ) : (
            <div className="grid gap-4">
              <FieldLabel label={t("field.url")}>
                <Input
                  value={form.url}
                  onChange={(event) => setField("url", event.target.value)}
                  placeholder={FORM_SAMPLES.url}
                  spellCheck={false}
                />
              </FieldLabel>
              <FieldLabel label={t("field.bearerTokenEnvVar")}>
                <Input
                  value={form.bearerTokenEnvVar}
                  onChange={(event) => setField("bearerTokenEnvVar", event.target.value)}
                  placeholder={FORM_SAMPLES.bearerTokenEnvVar}
                  spellCheck={false}
                />
              </FieldLabel>
              <FieldLabel label={t("field.httpHeaders")}>
                <Textarea
                  value={form.httpHeadersText}
                  onChange={(event) => setField("httpHeadersText", event.target.value)}
                  placeholder={FORM_SAMPLES.httpHeaders}
                  spellCheck={false}
                />
                <TextareaHelp>{t("field.httpHeadersHelp")}</TextareaHelp>
              </FieldLabel>
              <FieldLabel label={t("field.envHttpHeaders")}>
                <Textarea
                  value={form.envHttpHeadersText}
                  onChange={(event) => setField("envHttpHeadersText", event.target.value)}
                  placeholder={FORM_SAMPLES.envHttpHeaders}
                  spellCheck={false}
                />
                <TextareaHelp>{t("field.envHttpHeadersHelp")}</TextareaHelp>
              </FieldLabel>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <FieldLabel label={t("field.env")}>
              <Textarea
                value={form.envText}
                onChange={(event) => setField("envText", event.target.value)}
                placeholder={FORM_SAMPLES.env}
                spellCheck={false}
              />
              <TextareaHelp>{t("field.envHelp")}</TextareaHelp>
            </FieldLabel>
            <FieldLabel label={t("field.envVars")}>
              <Textarea
                value={form.envVarsText}
                onChange={(event) => setField("envVarsText", event.target.value)}
                placeholder={FORM_SAMPLES.envVars}
                spellCheck={false}
              />
              <TextareaHelp>{t("field.envVarsHelp")}</TextareaHelp>
            </FieldLabel>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <FieldLabel label={t("field.startupTimeout")}>
              <Input
                value={form.startupTimeoutSec}
                onChange={(event) => setField("startupTimeoutSec", event.target.value)}
                inputMode="decimal"
                placeholder="10"
              />
            </FieldLabel>
            <FieldLabel label={t("field.toolTimeout")}>
              <Input
                value={form.toolTimeoutSec}
                onChange={(event) => setField("toolTimeoutSec", event.target.value)}
                inputMode="decimal"
                placeholder="60"
              />
            </FieldLabel>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <FieldLabel label={t("field.enabledTools")}>
              <Textarea
                value={form.enabledToolsText}
                onChange={(event) => setField("enabledToolsText", event.target.value)}
                spellCheck={false}
              />
            </FieldLabel>
            <FieldLabel label={t("field.disabledTools")}>
              <Textarea
                value={form.disabledToolsText}
                onChange={(event) => setField("disabledToolsText", event.target.value)}
                spellCheck={false}
              />
            </FieldLabel>
            <FieldLabel label={t("field.oauthScopes")}>
              <Textarea
                value={form.oauthScopesText}
                onChange={(event) => setField("oauthScopesText", event.target.value)}
                spellCheck={false}
              />
            </FieldLabel>
          </div>

          <div className="flex flex-wrap items-center gap-5 border-t pt-4">
            <label className="flex items-center gap-2 text-xs font-medium text-foreground/80">
              <Switch
                checked={form.enabled}
                onCheckedChange={(value) => setField("enabled", Boolean(value))}
              />
              {t("field.enabled")}
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-foreground/80">
              <Switch
                checked={form.required}
                onCheckedChange={(value) => setField("required", Boolean(value))}
              />
              {t("field.required")}
            </label>
          </div>

          {form.secretFields.length > 0 ? (
            <fieldset className="grid gap-2 border-t pt-4">
              <legend className="text-xs font-medium">{t("secrets.title")}</legend>
              <p className="text-[11px] leading-relaxed text-muted-foreground/70">
                {t("secrets.description")}
              </p>
              {form.secretFields.map((field) => (
                <div key={field} className="flex items-center gap-2 text-xs">
                  <Checkbox
                    aria-label={t("secrets.clear", { field })}
                    checked={form.clearedSecretFields.includes(field)}
                    onCheckedChange={(checked) =>
                      setField(
                        "clearedSecretFields",
                        checked === true
                          ? [...form.clearedSecretFields, field]
                          : form.clearedSecretFields.filter((entry) => entry !== field),
                      )
                    }
                  />
                  <span aria-hidden>
                    {t.rich("secrets.clear", {
                      field: (
                        <code key="field" className="font-mono">
                          {field}
                        </code>
                      ),
                    })}
                  </span>
                </div>
              ))}
            </fieldset>
          ) : null}

          {validationError ? <SettingsNotice tone="error">{validationError}</SettingsNotice> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("dialog.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {saving ? <LoaderIcon className="animate-spin" /> : <SaveIcon />}
            {t("dialog.save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function workspaceOptionLabel(t: PluginsTranslator, workspace: McpWorkspace): string {
  return `${workspaceProviderDisplayName(workspace)} · ${t(`nativeScope.${workspace.nativeScope}`)}`;
}

function WorkspaceSelect({
  workspaces,
  selectedWorkspaceId,
  onChange,
}: {
  readonly workspaces: readonly McpWorkspace[];
  readonly selectedWorkspaceId: string | null;
  readonly onChange: (workspaceId: string) => void;
}) {
  const t = useTranslation(settingsPluginsMessages);
  if (workspaces.length <= 1 || !selectedWorkspaceId) return null;
  const selected = workspaces.find((workspace) => workspace.id === selectedWorkspaceId);

  return (
    <Select
      value={selectedWorkspaceId}
      onValueChange={(workspaceId) => {
        if (workspaceId) onChange(workspaceId);
      }}
    >
      <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={t("workspace.label")}>
        <SelectValue>
          {selected ? workspaceOptionLabel(t, selected) : t("workspace.select")}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {workspaces.map((workspace) => (
          <SelectItem hideIndicator key={workspace.id} value={workspace.id}>
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{workspaceOptionLabel(t, workspace)}</span>
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {workspace.displayPath}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ProviderSupportSection({
  providers,
  selectedWorkspaceId,
  onSelectWorkspace,
}: {
  readonly providers: readonly McpProviderSupport[];
  readonly selectedWorkspaceId: string | null;
  readonly onSelectWorkspace: (workspaceId: string) => void;
}) {
  const t = useTranslation(settingsPluginsMessages);
  if (providers.length === 0) return null;

  return (
    <SettingsSection title={t("providers.title")} description={t("providers.description")}>
      {providers.map((provider) => {
        const driverOption = getDriverOption(provider.driver);
        const Icon = driverOption?.icon ?? ServerIcon;
        const workspaceSelected =
          provider.workspaceId !== undefined && provider.workspaceId === selectedWorkspaceId;
        const canSelectWorkspace = provider.workspaceId !== undefined && !workspaceSelected;

        return (
          <SettingsRow
            key={provider.instanceId}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <span className="relative flex size-5 shrink-0 items-center justify-center">
                  <Icon className="size-4 text-muted-foreground" />
                  {provider.accentColor ? (
                    <span
                      className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card"
                      style={{ backgroundColor: provider.accentColor }}
                    />
                  ) : null}
                </span>
                <span className="truncate">{providerDisplayName(provider)}</span>
                <span className="truncate font-mono text-[11px] font-normal text-muted-foreground/70">
                  {provider.instanceId}
                </span>
              </span>
            }
            description={provider.message}
            control={
              <>
                <Badge size="sm" variant={mcpProviderSupportStatus(provider).tone}>
                  {provider.enabled
                    ? t(`providerStatus.${provider.status}`)
                    : t("providerStatus.disabled")}
                </Badge>
                {provider.workspaceId ? (
                  <Button
                    size="xs"
                    variant={workspaceSelected ? "secondary" : "outline"}
                    disabled={!canSelectWorkspace}
                    onClick={() => {
                      if (provider.workspaceId) onSelectWorkspace(provider.workspaceId);
                    }}
                  >
                    {workspaceSelected ? t("providers.showing") : t("providers.show")}
                  </Button>
                ) : null}
              </>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function InventoryColumn({
  title,
  items,
}: {
  readonly title: string;
  readonly items: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly detail?: string | undefined;
  }>;
}) {
  const t = useTranslation(settingsPluginsMessages);
  return (
    <div className="min-w-0">
      <h4 className="mb-1.5 text-xs font-medium text-foreground">
        {title} <span className="font-normal text-muted-foreground">{items.length}</span>
      </h4>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground/70">{t("inventory.none")}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.key} className="min-w-0">
              <p className="truncate text-xs text-foreground">{item.name}</p>
              {item.detail ? (
                <p className="line-clamp-2 text-[11px] text-muted-foreground">{item.detail}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function InventoryList({ server }: { readonly server: McpServer }) {
  const t = useTranslation(settingsPluginsMessages);
  if (
    server.tools.length === 0 &&
    server.resources.length === 0 &&
    server.resourceTemplates.length === 0
  ) {
    return <p className="text-xs text-muted-foreground/70">{t("inventory.empty")}</p>;
  }

  return (
    <div className="grid gap-5 md:grid-cols-3">
      <InventoryColumn
        title={t("inventory.tools")}
        items={server.tools.slice(0, 12).map((tool) => ({
          key: tool.name,
          name: tool.title ?? tool.name,
          detail: tool.description ?? undefined,
        }))}
      />
      <InventoryColumn
        title={t("inventory.resources")}
        items={server.resources.slice(0, 10).map((resource) => ({
          key: resource.uri,
          name: resource.title ?? resource.name,
          detail: resource.uri,
        }))}
      />
      <InventoryColumn
        title={t("inventory.templates")}
        items={server.resourceTemplates.slice(0, 10).map((template) => ({
          key: template.uriTemplate,
          name: template.title ?? template.name,
          detail: template.uriTemplate,
        }))}
      />
    </div>
  );
}

function McpServerCard({
  server,
  capabilities,
  writable,
  mutating,
  onToggleEnabled,
  onEdit,
  onRemove,
  onOauthLogin,
}: {
  readonly server: McpServer;
  readonly capabilities: McpProviderCapabilities;
  readonly writable: boolean;
  readonly mutating: boolean;
  readonly onToggleEnabled: (server: McpServer, enabled: boolean) => void;
  readonly onEdit: (server: McpServer) => void;
  readonly onRemove: (server: McpServer) => void;
  readonly onOauthLogin: (server: McpServer) => void;
}) {
  const t = useTranslation(settingsPluginsMessages);
  const [expanded, setExpanded] = useState(false);
  const connection =
    server.config.transport === "unknown"
      ? t("server.unknownConfig")
      : summarizeMcpServerConnection(server);
  const inventoryAvailable = capabilities.inventory === "available";
  const status = mcpServerStatus(server);
  const authKey = AUTH_STATUS_KEYS[server.authStatus];
  const meta = [
    server.config.transport.toUpperCase(),
    ...(inventoryAvailable
      ? [
          t("server.toolCount", { count: server.tools.length }),
          t("server.resourceCount", {
            count: server.resources.length + server.resourceTemplates.length,
          }),
        ]
      : [t("server.inventoryUnavailable")]),
    authKey ? t(authKey) : null,
  ].filter(Boolean);

  return (
    <div
      data-mcp-server={server.name}
      className={cn("min-w-0 border-t border-border/60 first:border-t-0")}
    >
      <div
        className={cn(
          "flex min-w-0 flex-col gap-3 py-3.5 sm:flex-row sm:items-center",
          SETTINGS_INSET_CLASS,
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {server.config.transport === "http" ? (
              <Globe2Icon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <h3 className="min-w-0 truncate text-[13px] font-medium text-foreground">
              {server.name}
            </h3>
            <Badge size="sm" variant={status.tone}>
              {t(mcpServerStatusKey(server))}
            </Badge>
            <Badge size="sm" variant="outline">
              {t(`source.${server.source}`)}
            </Badge>
          </div>
          <p
            className="mt-1 truncate font-mono text-[11px] text-muted-foreground"
            title={connection}
          >
            {connection}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground/80">{meta.join(" · ")}</p>
          {server.error ? (
            <p className="mt-1.5 break-words text-xs text-destructive-foreground">{server.error}</p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {capabilities.oauth === "available" && server.authStatus === "notLoggedIn" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={mutating}
              onClick={() => onOauthLogin(server)}
              aria-label={t("server.logInLabel", { server: server.name })}
            >
              <LogInIcon />
              {t("server.logIn")}
            </Button>
          ) : null}
          {writable && capabilities.upsert === "available" ? (
            <Button size="xs" variant="outline" onClick={() => onEdit(server)} disabled={mutating}>
              {t("server.edit")}
            </Button>
          ) : null}
          {writable && capabilities.remove === "available" ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground hover:text-destructive-foreground"
                    disabled={mutating}
                    onClick={() => onRemove(server)}
                    aria-label={t("server.removeLabel", { server: server.name })}
                  >
                    <Trash2Icon />
                  </Button>
                }
              />
              <TooltipPopup>{t("server.remove")}</TooltipPopup>
            </Tooltip>
          ) : null}
          {writable && capabilities.enableDisable === "available" ? (
            <Switch
              checked={server.config.enabled}
              disabled={mutating}
              onCheckedChange={(checked) => onToggleEnabled(server, Boolean(checked))}
              aria-label={t("server.enableLabel", { server: server.name })}
            />
          ) : null}
          {inventoryAvailable ? (
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={() => setExpanded((current) => !current)}
              aria-expanded={expanded}
              aria-label={t("server.toggleInventory", { server: server.name })}
            >
              <ChevronDownIcon
                className={cn(
                  "transition-transform duration-(--app-motion-duration-chip)",
                  expanded && "rotate-180",
                )}
              />
            </Button>
          ) : null}
        </div>
      </div>

      {expanded && inventoryAvailable ? (
        <div
          className={cn(
            "settings-subsections-enter border-t border-border/60 bg-muted/30 py-3.5",
            SETTINGS_INSET_CLASS,
          )}
        >
          <InventoryList server={server} />
        </div>
      ) : null}
    </div>
  );
}

export function McpServersSettings() {
  const t = useTranslation(settingsPluginsMessages);
  const { list } = useLocaleFormatters();
  const settingsTarget = useSettingsTarget();
  const mcpApi = useMemo(
    () =>
      settingsTarget ? readEnvironmentApi(settingsTarget.environmentId)?.mcp : ensureLocalApi().mcp,
    [settingsTarget],
  );
  const [workspacesResult, setWorkspacesResult] = useState<McpListWorkspacesResult | null>(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<McpListServersResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [mutatingName, setMutatingName] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<McpServer | null>(null);
  const [error, setError] = useState<string | null>(null);

  const workspaces = workspacesResult?.workspaces ?? EMPTY_WORKSPACES;
  const providers = workspacesResult?.providers ?? EMPTY_PROVIDERS;
  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? null,
    [selectedWorkspaceId, workspaces],
  );
  const selectedCapabilities = selectedWorkspace?.capabilities;
  const selectedProviderName = selectedWorkspace
    ? workspaceProviderDisplayName(selectedWorkspace)
    : t("mcp.providerFallback");

  // The selection is read through a ref so loading does not depend on it:
  // the initial load runs once per MCP API, and a selection change loads only
  // that workspace's servers (each listing can start an agent's MCP runtime).
  const selectedWorkspaceIdRef = useRef<string | null>(null);
  const selectWorkspace = useCallback((workspaceId: string | null) => {
    selectedWorkspaceIdRef.current = workspaceId;
    setSelectedWorkspaceId(workspaceId);
  }, []);
  // Only the latest server listing (or mutation result) for the selected workspace applies.
  const snapshotGenerationRef = useRef(0);
  // Only the latest listing owns the refreshing flag. Kept apart from the
  // snapshot generation: a mutation result that supersedes an in-flight
  // listing must not leave that listing unable to clear the flag.
  const loadGenerationRef = useRef(0);
  const applyServersResult = useCallback((workspaceId: string, result: McpListServersResult) => {
    if (selectedWorkspaceIdRef.current !== workspaceId) return;
    snapshotGenerationRef.current += 1;
    setSnapshot(result);
  }, []);

  const loadServers = useCallback(
    async (workspaceId: string, options?: { quiet?: boolean }) => {
      const loadGeneration = ++loadGenerationRef.current;
      const snapshotGeneration = ++snapshotGenerationRef.current;
      const isCurrent = () =>
        snapshotGeneration === snapshotGenerationRef.current &&
        selectedWorkspaceIdRef.current === workspaceId;
      if (!options?.quiet) setRefreshing(true);
      setError(null);
      try {
        const result = await requireMcpApi(mcpApi, t).listServers({
          workspaceId: McpWorkspaceId.make(workspaceId),
          detail: "full",
        });
        if (isCurrent()) setSnapshot(result);
      } catch (cause) {
        if (!isCurrent()) return;
        setError(errorMessage(cause, t("servers.loadFailed")));
        showErrorToast(t, t("toast.loadServersFailed"), cause);
      } finally {
        if (loadGeneration === loadGenerationRef.current) setRefreshing(false);
      }
    },
    [mcpApi, t],
  );

  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await requireMcpApi(mcpApi, t).listWorkspaces();
      setWorkspacesResult(result);
      const nextSelected =
        result.workspaces.find((workspace) => workspace.id === selectedWorkspaceIdRef.current)
          ?.id ??
        result.workspaces[0]?.id ??
        null;
      selectWorkspace(nextSelected);
      if (nextSelected) {
        await loadServers(nextSelected, { quiet: true });
      } else {
        setSnapshot(null);
      }
    } catch (cause) {
      setError(errorMessage(cause, t("servers.loadWorkspacesFailed")));
      showErrorToast(t, t("toast.loadWorkspacesFailed"), cause);
    } finally {
      setLoading(false);
    }
  }, [loadServers, mcpApi, selectWorkspace, t]);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  const refresh = async () => {
    if (!selectedWorkspaceId) {
      await loadWorkspaces();
      return;
    }
    await loadServers(selectedWorkspaceId);
  };

  const reload = async () => {
    if (!selectedWorkspaceId) return;
    setRefreshing(true);
    try {
      const result = await requireMcpApi(mcpApi, t).reloadServers({
        workspaceId: McpWorkspaceId.make(selectedWorkspaceId),
      });
      applyServersResult(selectedWorkspaceId, result);
      toastManager.add(stackedThreadToast({ type: "success", title: t("toast.reloaded") }));
    } catch (cause) {
      showErrorToast(t, t("toast.reloadFailed"), cause);
    } finally {
      setRefreshing(false);
    }
  };

  const submitForm = async (form: McpServerFormState) => {
    if (!selectedWorkspaceId) return;
    const result = await requireMcpApi(mcpApi, t).upsertServer({
      workspaceId: McpWorkspaceId.make(selectedWorkspaceId),
      name: McpServerName.make(form.name.trim()),
      config: configFromMcpServerForm(form),
      secretMutations: secretMutationsFromMcpServerForm(form),
    });
    applyServersResult(selectedWorkspaceId, result);
    toastManager.add(stackedThreadToast({ type: "success", title: t("toast.saved") }));
  };

  const toggleEnabled = async (server: McpServer, enabled: boolean) => {
    if (!selectedWorkspaceId) return;
    setMutatingName(server.name);
    try {
      const result = await requireMcpApi(mcpApi, t).setServerEnabled({
        workspaceId: McpWorkspaceId.make(selectedWorkspaceId),
        name: server.name,
        enabled,
      });
      applyServersResult(selectedWorkspaceId, result);
    } catch (cause) {
      showErrorToast(t, t("toast.updateFailed"), cause);
    } finally {
      setMutatingName(null);
    }
  };

  const removeServer = async (server: McpServer) => {
    if (!selectedWorkspaceId) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      t("servers.removeConfirm", { server: server.name }),
    );
    if (!confirmed) return;
    setMutatingName(server.name);
    try {
      const result = await requireMcpApi(mcpApi, t).removeServer({
        workspaceId: McpWorkspaceId.make(selectedWorkspaceId),
        name: server.name,
      });
      applyServersResult(selectedWorkspaceId, result);
      toastManager.add(stackedThreadToast({ type: "success", title: t("toast.removed") }));
    } catch (cause) {
      showErrorToast(t, t("toast.removeFailed"), cause);
    } finally {
      setMutatingName(null);
    }
  };

  const startOauthLogin = async (server: McpServer) => {
    if (!selectedWorkspaceId) return;
    setMutatingName(server.name);
    try {
      const result = await requireMcpApi(mcpApi, t).startOauthLogin({
        workspaceId: McpWorkspaceId.make(selectedWorkspaceId),
        serverName: server.name,
        scopes: server.config.oauthScopes,
      });
      await ensureLocalApi().shell.openExternal(result.authorizationUrl);
      toastManager.add(stackedThreadToast({ type: "success", title: t("toast.oauthOpened") }));
    } catch (cause) {
      showErrorToast(t, t("toast.oauthFailed"), cause);
    } finally {
      setMutatingName(null);
    }
  };

  const openAddDialog = () => {
    setEditingServer(null);
    setDialogOpen(true);
  };

  const openEditDialog = (server: McpServer) => {
    setEditingServer(server);
    setDialogOpen(true);
  };

  const limits = selectedWorkspace
    ? mcpWorkspaceLimitLabels(t, selectedWorkspace, selectedProviderName)
    : [];

  return (
    <SettingsPageContainer>
      <AgentToolsSettings />
      <SettingsSection
        title={t("servers.title")}
        description={
          selectedWorkspace
            ? t("servers.description", { provider: selectedProviderName })
            : t("servers.descriptionNone")
        }
        headerAction={
          <>
            <WorkspaceSelect
              workspaces={workspaces}
              selectedWorkspaceId={selectedWorkspaceId}
              onChange={(workspaceId) => {
                selectWorkspace(workspaceId);
                void loadServers(workspaceId);
              }}
            />
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => void refresh()}
                    disabled={loading || refreshing}
                    aria-label={t("servers.refreshLabel")}
                  >
                    <RefreshCwIcon className={cn((loading || refreshing) && "animate-spin")} />
                  </Button>
                }
              />
              <TooltipPopup>{t("servers.refresh")}</TooltipPopup>
            </Tooltip>
            {selectedCapabilities?.reload === "available" ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!selectedWorkspaceId || refreshing}
                onClick={() => void reload()}
              >
                <WrenchIcon />
                {t("servers.reload")}
              </Button>
            ) : null}
            {selectedCapabilities?.upsert === "available" ? (
              <Button size="xs" disabled={!selectedWorkspaceId} onClick={openAddDialog}>
                <PlusIcon />
                {t("servers.add")}
              </Button>
            ) : null}
          </>
        }
      >
        {selectedWorkspace ? (
          <SettingsBlock className="bg-muted/30 py-3">
            <p
              className="truncate font-mono text-[11px] text-foreground"
              title={snapshot?.configPath ?? selectedWorkspace.displayPath}
            >
              {snapshot?.configPath ?? selectedWorkspace.displayPath}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {[
                t(`nativeScope.${selectedWorkspace.nativeScope}`),
                t("workspace.usedBy", {
                  instances: list(
                    selectedWorkspace.providerInstances.map(
                      (instance) => instance.displayName ?? instance.instanceId,
                    ),
                  ),
                }),
                ...limits,
              ].join(" · ")}
            </p>
          </SettingsBlock>
        ) : null}

        {workspacesResult?.issues.length || error ? (
          <SettingsBlock className="flex flex-col gap-2">
            {workspacesResult?.issues.map((issue) => (
              <SettingsNotice key={`${issue.instanceId}:${issue.message}`} tone="warning">
                <span className="font-medium text-foreground">{issue.instanceId}</span>:{" "}
                {issue.message}
              </SettingsNotice>
            ))}
            {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
          </SettingsBlock>
        ) : null}

        {loading ? (
          <SettingsBlock className="flex min-h-40 items-center justify-center">
            <LoaderIcon className="size-5 animate-spin text-muted-foreground" />
          </SettingsBlock>
        ) : workspaces.length === 0 ? (
          <SettingsEmpty
            icon={<ServerIcon />}
            title={t("servers.noProfilesTitle")}
            description={t("servers.noProfilesDescription")}
          />
        ) : snapshot?.servers.length === 0 ? (
          <SettingsEmpty
            icon={<CheckCircle2Icon />}
            title={t("servers.emptyTitle")}
            description={t("servers.emptyDescription", { provider: selectedProviderName })}
            action={
              selectedCapabilities?.upsert === "available" ? (
                <Button size="sm" onClick={openAddDialog}>
                  <PlusIcon />
                  {t("servers.add")}
                </Button>
              ) : null
            }
          />
        ) : (
          <div className="min-w-0 border-t border-border/60 first:border-t-0">
            {snapshot?.servers.map((server) => (
              <McpServerCard
                key={server.name}
                server={server}
                capabilities={
                  selectedCapabilities ?? {
                    readConfiguration: "unavailable",
                    upsert: "unavailable",
                    remove: "unavailable",
                    enableDisable: "unavailable",
                    reload: "unavailable",
                    health: "unavailable",
                    inventory: "unavailable",
                    oauth: "unavailable",
                    externalAgentControl: "unavailable",
                    automaticAgentControl: "unavailable",
                    scopes: [],
                  }
                }
                writable={isMcpServerWritable(server, selectedWorkspace)}
                mutating={mutatingName === server.name}
                onToggleEnabled={(target, enabled) => void toggleEnabled(target, enabled)}
                onEdit={openEditDialog}
                onRemove={(target) => void removeServer(target)}
                onOauthLogin={(target) => void startOauthLogin(target)}
              />
            ))}
          </div>
        )}
      </SettingsSection>

      <ProviderSupportSection
        providers={providers}
        selectedWorkspaceId={selectedWorkspaceId}
        onSelectWorkspace={(workspaceId) => {
          selectWorkspace(workspaceId);
          void loadServers(workspaceId);
        }}
      />

      <McpServerDialog
        open={dialogOpen}
        server={editingServer}
        providerName={selectedProviderName}
        onOpenChange={setDialogOpen}
        onSubmit={submitForm}
      />
    </SettingsPageContainer>
  );
}
