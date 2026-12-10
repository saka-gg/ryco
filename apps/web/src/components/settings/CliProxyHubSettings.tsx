import {
  WS_METHODS,
  type CliProxyHubConfig,
  type CliProxyHubId,
  type CliProxyTestHubInput,
  type CliProxyTestHubResult,
  type ServerSettingsPatch,
} from "@ryco/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  CheckCircle2Icon,
  LoaderIcon,
  PencilIcon,
  PlugZapIcon,
  PlusIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";

import { updateEnvironmentServerSettings } from "../../environments/runtime";
import { readEnvironmentApi } from "../../environmentApi";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useTranslation } from "../../i18n";
import { ensureLocalApi } from "../../localApi";
import { applySettingsUpdated, useServerConfig } from "../../rpc/serverState";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import { useSettingsTarget } from "../../settingsTarget";
import { parseStatisticsSearch } from "../statistics/statisticsSearch";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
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
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  buildCliProxyHubEntry,
  savedKeyApplies,
  savedCloudflareSecretApplies,
  makeCliProxyHubId,
  validateCliProxyHubDraft,
  type CliProxyHubDraft,
} from "./cliProxyHubs.logic";
import {
  SettingsEmpty,
  SettingsField,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { errorMessage } from "~/lib/errorMessage";

type TestHub = (input: CliProxyTestHubInput) => Promise<CliProxyTestHubResult>;

function hubDisplayName(hub: CliProxyHubConfig): string {
  if (hub.label) return hub.label;
  try {
    return new URL(hub.url).host;
  } catch {
    return hub.url;
  }
}

/**
 * CLIProxyAPI hubs this node reads subscription usage from. Node-scoped settings. Not part of
 * the frozen web phone tier, which has no Limits view either.
 */
export function CliProxyHubSettings() {
  const t = useTranslation(settingsProvidersMessages);
  const config = useServerConfig();
  const target = useSettingsTarget();
  const tier = usePresentationTier();
  const navigate = useNavigate();
  const closeSettings = useSettingsDialogStore((state) => state.closeSettings);
  const settingsCapability = useHostedRpcCapability(
    WS_METHODS.serverUpdateSettings,
    target?.environmentId ?? null,
  );
  const hubs = config?.settings.cliProxyHubs ?? {};
  const entries = (Object.entries(hubs) as Array<[CliProxyHubId, CliProxyHubConfig]>).toSorted(
    ([, left], [, right]) => hubDisplayName(left).localeCompare(hubDisplayName(right)),
  );
  // An older node drops `cliProxyHubs` from settings patches without an error.
  const unsupported = config !== null && config.environment.capabilities.cliProxyHubs !== true;
  const blocked =
    !config ||
    unsupported ||
    !settingsCapability.allowed ||
    Boolean(target && (!target.connected || target.canManage === false));
  const [editing, setEditing] = useState<{ readonly hubId: CliProxyHubId | null } | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<{
    readonly hubId: CliProxyHubId;
    readonly name: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const writePatch = useCallback(
    async (patch: ServerSettingsPatch) => {
      if (target) await updateEnvironmentServerSettings(target.environmentId, patch);
      else applySettingsUpdated(await ensureLocalApi().server.updateSettings(patch));
    },
    [target],
  );

  const runWrite = (patch: ServerSettingsPatch) => {
    setError(null);
    void writePatch(patch).catch((cause: unknown) =>
      setError(errorMessage(cause, t("hub.saveFailedRetry"))),
    );
  };

  const testHub = useCallback<TestHub>(
    (input) => {
      const server = target
        ? readEnvironmentApi(target.environmentId)?.server
        : ensureLocalApi().server;
      // Older nodes are blocked above by their capabilities; no API means no connection.
      return server?.testCliProxyHub
        ? server.testCliProxyHub(input)
        : Promise.reject(new Error(t("hub.notConnected")));
    },
    [target, t],
  );

  const openLimits = () => {
    closeSettings();
    void navigate({
      to: "/statistics",
      search: parseStatisticsSearch({
        view: "limits",
        ...(target ? { environmentIds: [target.environmentId] } : {}),
      }),
    });
  };

  const editingHub = editing?.hubId ? hubs[editing.hubId] : undefined;

  if (tier === "phone") return null;

  return (
    <SettingsSection
      title={t("hub.title")}
      owner="node"
      description={t("hub.description")}
      headerAction={
        <div className="flex items-center gap-1.5">
          {entries.length > 0 && !unsupported ? (
            <Button size="xs" variant="ghost" onClick={openLimits}>
              {t("hub.viewLimits")} <ArrowUpRightIcon />
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="outline"
            disabled={blocked}
            onClick={() => setEditing({ hubId: null })}
            aria-label={t("hub.addLabel")}
          >
            <PlusIcon />
            {t("hub.add")}
          </Button>
        </div>
      }
    >
      {unsupported ? (
        <div className="border-b border-border/60 px-4 py-3 sm:px-5">
          <SettingsNotice tone="warning">{t("hub.unsupported")}</SettingsNotice>
        </div>
      ) : null}
      {entries.length === 0 ? (
        <SettingsEmpty
          icon={<ServerIcon />}
          title={t("hub.emptyTitle")}
          description={t("hub.emptyDescription")}
        />
      ) : (
        entries.map(([hubId, hub]) => {
          const name = hubDisplayName(hub);
          return (
            <SettingsRow
              key={hubId}
              title={name}
              description={<span className="break-all font-mono text-[11px]">{hub.url}</span>}
              status={
                hub.managementKeyRedacted || hub.managementKey ? undefined : (
                  <span className="text-warning-foreground">{t("hub.noKey")}</span>
                )
              }
              control={
                <>
                  <Switch
                    checked={hub.enabled}
                    disabled={blocked}
                    onCheckedChange={(checked) =>
                      runWrite({ cliProxyHubs: { [hubId]: { ...hub, enabled: Boolean(checked) } } })
                    }
                    aria-label={t("hub.enableLabel", { name })}
                  />
                  <HubIconButton
                    label={t("hub.editLabel", { name })}
                    disabled={blocked}
                    onClick={() => setEditing({ hubId })}
                  >
                    <PencilIcon className="size-3.5" />
                  </HubIconButton>
                  <HubIconButton
                    label={t("hub.removeLabel", { name })}
                    disabled={blocked}
                    onClick={() => setPendingRemoval({ hubId, name })}
                  >
                    <Trash2Icon className="size-3.5" />
                  </HubIconButton>
                </>
              }
            />
          );
        })
      )}
      {error ? (
        <div className="border-t border-border/60 px-4 py-3 sm:px-5">
          <SettingsNotice tone="error">{error}</SettingsNotice>
        </div>
      ) : null}

      <CliProxyHubDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        hubId={editing?.hubId ?? null}
        existing={editingHub}
        existingIds={Object.keys(hubs)}
        cloudflareAccessSupported={
          config?.environment.capabilities.cliProxyCloudflareAccess === true
        }
        testHub={testHub}
        onSave={(hubId, entry) => writePatch({ cliProxyHubs: { [hubId]: entry } })}
        onLateSaveError={setError}
      />

      <AlertDialog
        open={pendingRemoval !== null}
        onOpenChange={(open) => !open && setPendingRemoval(null)}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingRemoval
                ? t("hub.removeTitle", { name: pendingRemoval.name })
                : t("hub.removeTitleFallback")}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("hub.removeDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("hub.cancel")}
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                const removal = pendingRemoval;
                setPendingRemoval(null);
                if (removal) runWrite({ cliProxyHubs: { [removal.hubId]: null } });
              }}
            >
              {t("hub.remove")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

function HubIconButton(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground"
            disabled={props.disabled}
            onClick={props.onClick}
            aria-label={props.label}
          >
            {props.children}
          </Button>
        }
      />
      <TooltipPopup side="top">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

type TestState =
  | { readonly status: "idle" }
  | { readonly status: "testing" }
  | { readonly status: "ok"; readonly result: CliProxyTestHubResult }
  | { readonly status: "failed"; readonly message: string };

function CliProxyHubDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly hubId: CliProxyHubId | null;
  readonly existing: CliProxyHubConfig | undefined;
  readonly existingIds: ReadonlyArray<string>;
  readonly cloudflareAccessSupported: boolean;
  readonly testHub: TestHub;
  readonly onSave: (hubId: CliProxyHubId, entry: CliProxyHubConfig) => Promise<void>;
  readonly onLateSaveError: (message: string) => void;
}) {
  // Uncompiled on purpose: Babel's React Compiler never compiled this function
  // (it bails on value blocks inside try/catch). Oxc can, but its render reads
  // have not been audited for purity yet. Remove after that audit.
  "use no memo";
  const t = useTranslation(settingsProvidersMessages);
  const { open, existing } = props;
  const [draft, setDraft] = useState<CliProxyHubDraft>({ url: "", label: "", managementKey: "" });
  const hasSavedKey = savedKeyApplies(draft.url, existing);
  const hasSavedCloudflareSecret = savedCloudflareSecretApplies(draft, existing);
  const savedKeyLeftBehind = existing?.managementKeyRedacted === true && !hasSavedKey;
  const [test, setTest] = useState<TestState>({ status: "idle" });
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  // A test or save answers the form it started from: closing the dialog ends that form, and
  // editing a field or testing again makes an earlier test's answer stale.
  const formSession = useRef(0);
  const testRun = useRef(0);
  const openChange = (next: boolean) => {
    if (!next) formSession.current += 1;
    props.onOpenChange(next);
  };
  // Reset the form when it opens for a hub, not on every settings push while it is open.
  const formKey = open ? (props.hubId ?? "new") : null;
  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  if (formKey !== initializedFor) {
    setInitializedFor(formKey);
    if (formKey !== null) {
      setDraft({
        url: existing?.url ?? "",
        label: existing?.label ?? "",
        managementKey: "",
        ...(props.cloudflareAccessSupported
          ? {
              cloudflareAccessClientId: existing?.cloudflareAccessClientId ?? "",
              cloudflareAccessClientSecret: "",
            }
          : {}),
      });
      setTest({ status: "idle" });
      setValidationError(null);
      setSaving(false);
    }
  }

  const update = (field: keyof CliProxyHubDraft, value: string) => {
    testRun.current += 1;
    setDraft((current) => ({ ...current, [field]: value }));
    setTest({ status: "idle" });
    setValidationError(null);
  };

  const runTest = () => {
    const invalid = validateCliProxyHubDraft(draft, { hasSavedKey, hasSavedCloudflareSecret });
    if (invalid) {
      setValidationError(invalid);
      return;
    }
    setTest({ status: "testing" });
    const session = formSession.current;
    const run = ++testRun.current;
    const current = () => formSession.current === session && testRun.current === run;
    const managementKey = draft.managementKey.trim();
    void props
      .testHub({
        url: draft.url.trim(),
        ...(managementKey ? { managementKey } : {}),
        ...(props.hubId ? { hubId: props.hubId } : {}),
        ...(props.cloudflareAccessSupported
          ? {
              cloudflareAccessClientId: draft.cloudflareAccessClientId?.trim() ?? "",
              cloudflareAccessClientSecret: draft.cloudflareAccessClientSecret?.trim() ?? "",
            }
          : {}),
      })
      .then(
        (result) => {
          if (current()) setTest({ status: "ok", result });
        },
        (cause: unknown) => {
          if (!current()) return;
          setTest({
            status: "failed",
            message: errorMessage(cause, t("hub.unreachable")),
          });
        },
      );
  };

  const save = async () => {
    const invalid = validateCliProxyHubDraft(draft, { hasSavedKey, hasSavedCloudflareSecret });
    if (invalid) {
      setValidationError(invalid);
      return;
    }
    setSaving(true);
    const session = formSession.current;
    try {
      const hubId = props.hubId ?? makeCliProxyHubId(draft.url, props.existingIds);
      await props.onSave(hubId, buildCliProxyHubEntry(draft, existing));
      if (formSession.current !== session) return;
      setSaving(false);
      openChange(false);
    } catch (cause) {
      const message = errorMessage(cause, t("hub.saveFailed"));
      // A save that fails after its dialog closed is reported by the section instead.
      if (formSession.current !== session) return props.onLateSaveError(message);
      setSaving(false);
      setValidationError(message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <DialogPopup className="max-w-lg" bottomStickOnMobile={false}>
        <DialogHeader>
          <DialogTitle>{props.hubId ? t("dialog.editTitle") : t("hub.addLabel")}</DialogTitle>
          <DialogDescription>{t("dialog.description")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <SettingsField
            label={t("dialog.url")}
            htmlFor="cliproxy-hub-url"
            description={t("dialog.urlDescription")}
          >
            <Input
              id="cliproxy-hub-url"
              value={draft.url}
              onChange={(event) => update("url", event.target.value)}
              // oxlint-disable-next-line ryco/no-untranslated-text -- a sample address
              placeholder="http://127.0.0.1:8317"
              spellCheck={false}
              autoCapitalize="none"
              autoComplete="off"
            />
          </SettingsField>
          <SettingsField
            label={t("dialog.key")}
            htmlFor="cliproxy-hub-key"
            description={
              hasSavedKey
                ? t("dialog.keySaved")
                : savedKeyLeftBehind
                  ? t("dialog.keyAddressChanged")
                  : t("dialog.keyDescription")
            }
          >
            <Input
              id="cliproxy-hub-key"
              type="password"
              value={draft.managementKey}
              onChange={(event) => update("managementKey", event.target.value)}
              placeholder={hasSavedKey ? "••••••••" : t("dialog.key")}
              autoComplete="off"
              spellCheck={false}
            />
          </SettingsField>
          <SettingsField
            label={t("dialog.cloudflareId")}
            htmlFor="cliproxy-hub-cloudflare-id"
            description={
              props.cloudflareAccessSupported
                ? t("dialog.cloudflareIdDescription")
                : t("dialog.cloudflareUnsupported")
            }
          >
            <Input
              id="cliproxy-hub-cloudflare-id"
              disabled={!props.cloudflareAccessSupported}
              value={draft.cloudflareAccessClientId ?? ""}
              onChange={(event) => update("cloudflareAccessClientId", event.target.value)}
              placeholder={t("dialog.cloudflareIdPlaceholder")}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </SettingsField>
          <SettingsField
            label={t("dialog.cloudflareSecret")}
            htmlFor="cliproxy-hub-cloudflare-secret"
            description={
              hasSavedCloudflareSecret
                ? t("dialog.cloudflareSecretSaved")
                : t("dialog.cloudflareSecretDescription")
            }
          >
            <Input
              id="cliproxy-hub-cloudflare-secret"
              disabled={!props.cloudflareAccessSupported}
              type="password"
              value={draft.cloudflareAccessClientSecret ?? ""}
              onChange={(event) => update("cloudflareAccessClientSecret", event.target.value)}
              placeholder={
                hasSavedCloudflareSecret ? "••••••••" : t("dialog.cloudflareSecretPlaceholder")
              }
              autoComplete="off"
              spellCheck={false}
            />
          </SettingsField>
          <SettingsField
            label={t("dialog.label")}
            htmlFor="cliproxy-hub-label"
            description={t("dialog.labelDescription")}
          >
            <Input
              id="cliproxy-hub-label"
              value={draft.label}
              onChange={(event) => update("label", event.target.value)}
              placeholder={t("dialog.labelPlaceholder")}
            />
          </SettingsField>

          {validationError ? <SettingsNotice tone="error">{validationError}</SettingsNotice> : null}
          {test.status === "ok" ? (
            <p role="status" className="flex items-center gap-1.5 text-xs text-success-foreground">
              <CheckCircle2Icon className="size-3.5 shrink-0" aria-hidden />
              {test.result.version
                ? t("dialog.connectedVersion", {
                    version: test.result.version,
                    count: test.result.accountCount,
                  })
                : t("dialog.connected", { count: test.result.accountCount })}
            </p>
          ) : test.status === "failed" ? (
            <SettingsNotice tone="error">{test.message}</SettingsNotice>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            className="sm:mr-auto"
            onClick={runTest}
            disabled={saving || test.status === "testing"}
          >
            {test.status === "testing" ? <LoaderIcon className="animate-spin" /> : <PlugZapIcon />}
            {t("dialog.test")}
          </Button>
          <Button variant="outline" onClick={() => openChange(false)} disabled={saving}>
            {t("hub.cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? <LoaderIcon className="animate-spin" /> : null}
            {props.hubId ? t("dialog.save") : t("hub.add")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
