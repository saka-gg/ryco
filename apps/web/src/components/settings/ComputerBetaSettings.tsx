import {
  MAC_PROFILE_SERVICES,
  ThreadId,
  type ComputerGetAuditHistoryResult,
  type MacProfileService,
} from "@ryco/contracts";
import { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";
import { isThreadHiddenWhileSharing } from "@ryco/client-runtime/state/threads";
import { useCallback, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type {
  ComputerBetaPreferences,
  ComputerBetaState,
  DesktopAppSnapPermissionKind,
} from "@ryco/contracts";
import { useLocalComputerEnvironmentId } from "../../computerUse/localComputer";
import { readEnvironmentApi } from "../../environmentApi";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { useSharingPrivacy } from "../../sharingMode";
import { selectEnvironmentState, useStore } from "../../store";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ComputerInstructionsSettings } from "./ComputerInstructionsSettings";
import { ColorSwatchPicker } from "./ColorSwatchPicker";
import { PermissionStatusBadge } from "./PermissionStatusBadge";
import { SettingsBlock, SettingsNotice, SettingsRow, SettingsSection } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";
import { errorMessage } from "~/lib/errorMessage";

/** Distinct from the system cursor and from each other on light and dark windows. */
const CURSOR_SWATCHES = ["#e8794a", "#f43f5e", "#a855f7", "#3b82f6", "#14b8a6", "#22c55e"] as const;

/** App names macOS lists, used when the desktop app does not report its own. */
const APP_NAME = "Ryco";
const HELPER_APP_NAME = "Ryco Computer Use";
const COMPUTER_USE_COMMAND = "/computer-use";

const PERMISSIONS = [
  { kind: "accessibility", optional: false },
  { kind: "screenRecording", optional: false },
  { kind: "inputMonitoring", optional: true },
] as const satisfies ReadonlyArray<{
  kind: DesktopAppSnapPermissionKind;
  optional: boolean;
}>;

/** Agent Control on this Mac's own server; Computer Use's tools come through it. */
function useLocalAgentControl() {
  const t = useTranslation(settingsComputerUseMessages);
  const environmentId = useLocalComputerEnvironmentId();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const server = () => (environmentId ? readEnvironmentApi(environmentId)?.server : undefined);
  const refresh = useCallback(() => {
    const api = environmentId ? readEnvironmentApi(environmentId)?.server : undefined;
    if (!api) return;
    void api
      .getSettings()
      .then((settings) => setEnabled(settings.agentControl.enabled))
      .catch(() => undefined);
  }, [environmentId]);
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  const enable = async () => {
    const api = server();
    if (!api) throw new Error(t("beta.serverNotConnected"));
    const settings = await api.updateSettings({ agentControl: { enabled: true } });
    setEnabled(settings.agentControl.enabled);
  };
  return { enabled, enable };
}

type ComputerBetaApi = NonNullable<NonNullable<typeof window.desktopBridge>["computerBeta"]>;

/** Only the desktop app on a Mac can drive this Mac; elsewhere the section is absent. */
export function ComputerBetaSettings() {
  const api = window.desktopBridge?.computerBeta;
  return api ? <ComputerBetaSettingsPanel api={api} /> : null;
}

function PersonalMacPermissions({
  open,
}: {
  open: NonNullable<ComputerBetaApi["openPrivacyPane"]>;
}) {
  const t = useTranslation(settingsComputerUseMessages);
  const [failed, setFailed] = useState(false);
  return (
    <SettingsRow title={t("beta.personal")} description={t("beta.personalDescription")}>
      <div className="flex flex-wrap gap-2">
        {(
          [
            "AppleEvents",
            "AddressBook",
            "Calendar",
            "Reminders",
            "SystemPolicyDesktopFolder",
          ] as const
        ).map((service) => (
          <Button
            key={service}
            size="xs"
            variant="outline"
            onClick={() => {
              setFailed(false);
              void open(service).catch(() => setFailed(true));
            }}
          >
            {service === "SystemPolicyDesktopFolder"
              ? t("beta.folders")
              : t(`beta.profile.${service}`)}
          </Button>
        ))}
      </div>
      {failed ? (
        <p role="alert" className="text-destructive">
          {t("beta.privacyError")}
        </p>
      ) : null}
    </SettingsRow>
  );
}

function ManagedMacProfile({
  exportProfile,
}: {
  exportProfile: NonNullable<ComputerBetaApi["exportPrivacyProfile"]>;
}) {
  const t = useTranslation(settingsComputerUseMessages);
  const [selected, setSelected] = useState<readonly MacProfileService[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setSaved(null);
    setError(null);
    try {
      setSaved(await exportProfile(selected));
    } catch (cause) {
      setError(errorMessage(cause, t("beta.profile.error")));
    }
    setBusy(false);
  };
  return (
    <SettingsRow title={t("beta.profile.title")} description={t("beta.profile.description")}>
      <details className="rounded-md border px-3 py-2 text-xs">
        <summary className="cursor-pointer font-medium">{t("beta.profile.choose")}</summary>
        <p className="mt-2 leading-5 text-muted-foreground">{t("beta.profile.scope")}</p>
        <ul className="my-2 grid gap-x-6 sm:grid-cols-2">
          {MAC_PROFILE_SERVICES.map((service) => {
            const label = t(`beta.profile.${service}`);
            return (
              <li key={service} className="flex items-center justify-between gap-2 border-b py-2">
                <span>{label}</span>
                <Switch
                  aria-label={label}
                  disabled={busy}
                  checked={selected.includes(service)}
                  onCheckedChange={(checked) => {
                    setSaved(null);
                    setError(null);
                    setSelected((current) =>
                      checked ? [...current, service] : current.filter((item) => item !== service),
                    );
                  }}
                />
              </li>
            );
          })}
        </ul>
        <p className="mb-3 leading-5 text-muted-foreground">
          {t(selected.includes("AppleEvents") ? "beta.profile.receiver" : "beta.profile.requester")}
        </p>
        <Button
          size="xs"
          variant="outline"
          disabled={busy || !selected.length}
          onClick={() => void save()}
        >
          {t("beta.profile.export")}
        </Button>
        {saved ? (
          <p className="mt-2" role="status">
            {t("beta.profile.saved", { app: saved })}
          </p>
        ) : null}
        {error ? (
          <p className="mt-2 text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </details>
    </SettingsRow>
  );
}

interface ApprovalActions {
  busy: boolean;
  onRemove: (key: string) => void;
}

function ApprovalList({
  items,
  busy,
  onRemove,
}: ApprovalActions & { items: readonly { key: string; name: string }[] }) {
  const t = useTranslation(settingsComputerUseMessages);
  return (
    <ul className="divide-y divide-border/60 rounded-[min(var(--radius-md),0.5rem)] bg-muted/40 text-xs">
      {items.map(({ key, name }) => (
        <li key={key} className="flex items-center justify-between gap-3 px-3 py-1.5">
          <span className="truncate text-foreground" title={name}>
            {name}
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            aria-label={t("beta.approval.removeLabel", { name })}
            onClick={() => onRemove(key)}
          >
            {t("beta.approval.remove")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function ApprovedCuaChats({
  threadIds,
  ...actions
}: ApprovalActions & { threadIds: readonly string[] }) {
  const t = useTranslation(settingsComputerUseMessages);
  const environmentId = useLocalComputerEnvironmentId();
  const privacy = useSharingPrivacy();
  // Titles stay in the local thread store. Even a deleted chat's grant must remain revocable.
  const titles = useStore(
    useShallow((store) => {
      const { sidebarThreadSummaryById } = selectEnvironmentState(store, environmentId);
      return threadIds.map((id) => {
        const chat = sidebarThreadSummaryById[ThreadId.make(id)];
        return chat && !isThreadHiddenWhileSharing(chat, privacy) ? chat.title : undefined;
      });
    }),
  );
  return (
    <SettingsRow title={t("beta.cua.title")} description={t("beta.cua.description")}>
      <ApprovalList
        {...actions}
        items={threadIds.map((id, index) => ({
          key: id,
          name: titles[index] || t("beta.cua.unknown", { id }),
        }))}
      />
    </SettingsRow>
  );
}

function ComputerBetaSettingsPanel({ api }: { api: ComputerBetaApi }) {
  const t = useTranslation(settingsComputerUseMessages);
  const formatters = useLocaleFormatters();
  const [state, setState] = useState<ComputerBetaState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<ComputerGetAuditHistoryResult | null>(null);
  const agentControl = useLocalAgentControl();
  useEffect(() => {
    let mounted = true;
    let checked = false;
    const refresh = () => {
      void api
        .checkPermissions()
        .then((value) => {
          checked = true;
          if (mounted) setState(value);
        })
        .catch(() => undefined);
    };
    void api
      .getState()
      .then((value) => {
        if (mounted && !checked) setState(value);
      })
      .catch(() => undefined);
    const unsubscribe = api.onUpdate((event) => {
      if (event.type === "state") setState(event.state);
    });
    // The cached state may predate any check (after an update, nothing read the grants yet):
    // opening the panel reads them, so it never shows a stale-grant hint from unknown grants.
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      mounted = false;
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, [api]);
  if (state?.supported === false) return null;
  const run = async (operation: () => Promise<ComputerBetaState>) => {
    setBusy(true);
    setError(null);
    try {
      setState(await operation());
    } catch (cause) {
      setError(errorMessage(cause, t("beta.setupFailed")));
    } finally {
      setBusy(false);
    }
  };
  const change = (patch: Partial<ComputerBetaPreferences>) => {
    if (state) void run(() => api.setPreferences({ ...state.preferences, ...patch }));
  };
  const turnOn = () =>
    void run(async () => {
      if (agentControl.enabled !== true) await agentControl.enable();
      return api.turnOn();
    });
  const setup = state?.setup;
  const granted = setup !== undefined && setup.missing.length === 0;
  const on = granted && state?.preferences.defaultEnabled === true;
  const restartApp = window.desktopBridge?.restartApp;
  return (
    <SettingsSection
      title={t("beta.title")}
      description={t("beta.description")}
      headerAction={
        <Badge size="sm" variant="outline">
          {t("beta.badge")}
        </Badge>
      }
    >
      {granted ? (
        <SettingsRow
          title={t("beta.everyChat.title")}
          description={
            on ? (
              <>{t("beta.everyChat.on")}</>
            ) : (
              <>
                {t.rich("beta.everyChat.off", {
                  command: (
                    <code key="command" className="font-mono text-foreground">
                      {COMPUTER_USE_COMMAND}
                    </code>
                  ),
                })}
                {agentControl.enabled === false ? ` ${t("beta.everyChat.alsoAgentControl")}` : null}
              </>
            )
          }
          control={
            <Switch
              aria-label={t("beta.everyChat.label")}
              disabled={busy || !state}
              checked={on}
              onCheckedChange={(value) => (value ? turnOn() : change({ defaultEnabled: false }))}
            />
          }
        />
      ) : (
        <SettingsRow
          title={state?.preferences.defaultEnabled ? t("beta.setupUnfinished") : t("beta.off")}
          description={
            agentControl.enabled === false
              ? t("beta.offDescriptionAgentControl")
              : t("beta.offDescription")
          }
          control={
            <Button size="sm" disabled={busy || !state} onClick={turnOn}>
              {state?.preferences.defaultEnabled ? t("beta.continueSetup") : t("beta.turnOn")}
            </Button>
          }
        />
      )}
      {on ? (
        <SettingsRow
          title={t("beta.codex.title")}
          description={t.rich("beta.codex.description", {
            command: (
              <code key="command" className="font-mono text-foreground">
                {COMPUTER_USE_COMMAND}
              </code>
            ),
          })}
          control={
            <Switch
              aria-label={t("beta.codex.title")}
              disabled={busy}
              checked={state?.preferences.codexDefaultEnabled ?? false}
              onCheckedChange={(value) => change({ codexDefaultEnabled: Boolean(value) })}
            />
          }
        />
      ) : null}
      <ComputerInstructionsSettings />
      {setup?.movedToHelper ? (
        <SettingsBlock>
          <SettingsNotice
            tone="warning"
            title={t("beta.helper.title", {
              app: state?.permissions.appDisplayName || HELPER_APP_NAME,
            })}
            action={
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !state}
                onClick={() => void run(() => api.setup())}
              >
                {t("beta.helper.setUp")}
              </Button>
            }
          >
            {t("beta.helper.body")}
          </SettingsNotice>
        </SettingsBlock>
      ) : null}
      {(on || state?.preferences.defaultEnabled) && agentControl.enabled === false ? (
        <SettingsBlock>
          <SettingsNotice
            tone="warning"
            action={
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void agentControl.enable().catch((cause: unknown) => {
                    setError(errorMessage(cause, t("beta.agentControl.enableFailed")));
                  })
                }
              >
                {t("beta.agentControl.turnOn")}
              </Button>
            }
          >
            {t("beta.agentControl.off")}
          </SettingsNotice>
        </SettingsBlock>
      ) : null}
      <SettingsRow
        title={t("beta.permissions.title")}
        description={t("beta.permissions.description", {
          app: state?.permissions.appDisplayName || APP_NAME,
        })}
      >
        <ul className="grid gap-2">
          {PERMISSIONS.map((permission) => {
            const status = state?.permissions[`${permission.kind}Permission`];
            const label = t(`beta.permission.${permission.kind}.label`);
            return (
              <li
                key={permission.kind}
                className="flex items-center justify-between gap-3 rounded-[min(var(--radius-md),0.5rem)] bg-muted/50 px-2.5 py-2 text-xs"
              >
                <span className="min-w-0">
                  <span className="block truncate text-foreground">{label}</span>
                  <span className="block truncate text-muted-foreground">
                    {t(`beta.permission.${permission.kind}.detail`)}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <PermissionStatusBadge status={status} checked={status !== undefined} />
                  {state && status !== "granted" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      aria-label={
                        permission.optional
                          ? t("beta.permissions.turnOnLabel", { permission: label })
                          : t("beta.permissions.fixLabel", { permission: label })
                      }
                      onClick={() => void run(() => api.setupPermission(permission.kind))}
                    >
                      {permission.optional
                        ? t("beta.permissions.turnOn")
                        : t("beta.permissions.fix")}
                    </Button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
        {setup && !setup.escapeStop ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t("beta.permissions.noInputMonitoring")}
          </p>
        ) : null}
      </SettingsRow>
      {setup?.staleGrant ? (
        <SettingsBlock>
          <SettingsNotice
            tone="warning"
            title={t("beta.stale.title", { app: state?.permissions.appDisplayName || APP_NAME })}
            action={
              restartApp ? (
                <Button size="xs" variant="outline" onClick={() => void restartApp()}>
                  {t("beta.stale.restart")}
                </Button>
              ) : undefined
            }
          >
            {t("beta.stale.body", { app: state?.permissions.appDisplayName || APP_NAME })}
          </SettingsNotice>
        </SettingsBlock>
      ) : null}
      {api.openPrivacyPane ? <PersonalMacPermissions open={api.openPrivacyPane} /> : null}
      {api.exportPrivacyProfile ? (
        <ManagedMacProfile exportProfile={api.exportPrivacyProfile} />
      ) : null}
      <SettingsRow title={t("beta.apps.title")} description={t("beta.apps.description")}>
        {state?.approvedApps.length ? (
          <ApprovalList
            items={state.approvedApps}
            busy={busy}
            onRemove={(key) => void run(() => api.revokeApp(key))}
          />
        ) : (
          <p className="text-xs text-muted-foreground">{t("beta.apps.empty")}</p>
        )}
      </SettingsRow>
      {state?.approvedCuaThreadIds?.length ? (
        <ApprovedCuaChats
          threadIds={state.approvedCuaThreadIds}
          busy={busy}
          onRemove={(id) => void run(() => api.revokeCuaThread(id))}
        />
      ) : null}
      <SettingsRow
        title={t("beta.backgroundOnly")}
        description={t("beta.backgroundOnlyDescription")}
        control={
          <Switch
            aria-label={t("beta.backgroundOnly")}
            disabled={!state || busy}
            checked={state?.preferences.backgroundOnly ?? false}
            onCheckedChange={(value) => change({ backgroundOnly: !!value })}
          />
        }
      />
      <SettingsRow
        title={t("beta.preview.auto")}
        description={t("beta.preview.autoDescription")}
        control={
          <Switch
            aria-label={t("beta.preview.auto")}
            disabled={!state || busy}
            checked={state?.preferences.autoPreview ?? true}
            onCheckedChange={(value) => change({ autoPreview: !!value })}
          />
        }
      />
      <SettingsRow
        title={t("beta.preview.size")}
        description={t("beta.preview.sizeDescription")}
        control={
          <SettingsSelect<"compact" | "large">
            ariaLabel={t("beta.preview.size")}
            width="sm"
            value={state?.preferences.previewSize ?? "compact"}
            disabled={!state || busy}
            onValueChange={(value) => change({ previewSize: value })}
            options={[
              { value: "compact", label: t("beta.preview.compact") },
              { value: "large", label: t("beta.preview.large") },
            ]}
          />
        }
      />
      <SettingsRow title={t("beta.cursor.title")} description={t("beta.cursor.description")}>
        <ColorSwatchPicker
          ariaLabel={t("beta.cursor.title")}
          value={state?.preferences.cursorColor ?? null}
          disabled={!state}
          swatches={CURSOR_SWATCHES}
          defaultOption={{ label: t("beta.cursor.default") }}
          onChange={(cursorColor) => change({ cursorColor })}
        />
      </SettingsRow>
      <SettingsRow
        title={t("beta.history.title")}
        description={t("beta.history.description")}
        status={history?.truncated ? t("beta.history.truncated") : undefined}
        control={
          <>
            {history?.nextCursor ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void api
                    .getHistory({ before: history.nextCursor! })
                    .then(setHistory)
                    .catch(() => setError(t("beta.history.olderFailed")))
                }
              >
                {t("beta.history.older")}
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void api
                  .getHistory()
                  .then(setHistory)
                  .catch(() => setError(t("beta.history.loadFailed")))
              }
            >
              {history ? t("beta.history.refresh") : t("beta.history.load")}
            </Button>
          </>
        }
      >
        {history ? (
          history.entries.length ? (
            <ul className="max-h-64 divide-y divide-border/60 overflow-y-auto rounded-[min(var(--radius-md),0.5rem)] bg-muted/40 text-xs">
              {history.entries.map((entry) => (
                <li key={entry.id} className="flex justify-between gap-4 px-3 py-2">
                  <span className="truncate capitalize text-foreground">
                    {entry.tool.replaceAll("_", " ")}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {entry.effect.replaceAll("-", " ")} ·{" "}
                    {formatters.date(entry.ts, "timeWithSeconds")}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t("beta.history.empty")}</p>
          )
        ) : null}
      </SettingsRow>
      <SettingsBlock className="text-xs leading-relaxed text-muted-foreground">
        {setup?.escapeStop ? t("beta.stopHint.escape") : t("beta.stopHint.default")}
      </SettingsBlock>
      {error || state?.error ? (
        <SettingsBlock>
          <SettingsNotice tone="error" role="alert">
            {error ?? state?.error}
          </SettingsNotice>
        </SettingsBlock>
      ) : null}
    </SettingsSection>
  );
}
