import { ComputerBetaSettings } from "./ComputerBetaSettings";
import { useEffect, useRef, useState } from "react";
import type { ComputerBrowser, ComputerUsePolicy, ComputerUseState } from "@ryco/contracts";
import { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";
import { FolderOpenIcon, MousePointer2Icon, SquareIcon } from "lucide-react";
import { cn, isWindowsPlatform } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { PermissionStatusBadge } from "./PermissionStatusBadge";
import {
  SETTINGS_INSET_CLASS,
  SettingsBlock,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { errorMessage } from "~/lib/errorMessage";

/** Browser product names, not translated. */
const BROWSERS: ReadonlyArray<{ id: ComputerBrowser; name: string }> = [
  { id: "ryco", name: "Ryco Browser" },
  { id: "chrome", name: "Google Chrome" },
  { id: "brave", name: "Brave" },
  { id: "edge", name: "Microsoft Edge" },
];

/** Local machine settings; a remote environment never becomes the computer target implicitly. */
export function ComputerUseSettings() {
  const t = useTranslation(settingsComputerUseMessages);
  const api = window.desktopBridge?.computerUse;
  // Presentation only; desktop IPC still determines the actual runtime capabilities and permissions.
  const windows = isWindowsPlatform(navigator.platform);
  const [state, setState] = useState<ComputerUseState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [pairing, setPairing] = useState<string | null>(null);
  const [pairingBrowser, setPairingBrowser] = useState<ComputerBrowser | null>(null);
  const [extensionDirectory, setExtensionDirectory] = useState<string | null>(null);
  const permissionCheckRequested = useRef(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setError(t("use.copyFailed")),
  });
  useEffect(() => {
    if (!api) return;
    let mounted = true;
    let pending = false;
    const recheck = async (permissions = false) => {
      if (pending || !mounted) return;
      pending = true;
      try {
        const value = await (permissions ? api.checkPermissions() : api.getState());
        if (mounted) setState(value);
      } catch {
        if (mounted) setError(t("use.loadFailed"));
      } finally {
        pending = false;
      }
    };
    void recheck();
    const focus = () => {
      if (permissionCheckRequested.current) void recheck(true);
    };
    const visible = () => {
      if (document.visibilityState === "visible") focus();
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visible);
    const unsubscribe = api.onState((value) => {
      if (mounted) setState(value);
    });
    return () => {
      mounted = false;
      unsubscribe();
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [api, t]);
  if (!api) return null;
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (error) {
      setError(errorMessage(error, t("use.requestFailed")));
    } finally {
      setBusy(false);
    }
  };
  const update = (patch: Partial<ComputerUsePolicy>) => {
    if (state)
      void run(async () => {
        setState(await api.setPolicy({ ...state.policy, ...patch }));
        if (patch.enabled !== undefined) {
          permissionCheckRequested.current = patch.enabled;
          if (patch.enabled) setState(await api.checkPermissions());
        }
        setPairing(null);
      });
  };
  const requestPermission = (kind: "accessibility" | "screenRecording") => {
    permissionCheckRequested.current = true;
    void run(() => api.requestPermission(kind));
  };
  const appEntries = new Map(
    Object.keys(state?.policy.apps ?? {}).map((id) => [
      id,
      { id, name: id.replaceAll("\\", "/").split("/").pop() ?? id },
    ]),
  );
  for (const entry of state?.apps ?? []) appEntries.set(entry.id, entry);
  for (const browser of BROWSERS)
    appEntries.set(`browser:${browser.id}`, { id: `browser:${browser.id}`, name: browser.name });
  const enabled = state?.policy.enabled ?? false;
  const permissionChecked = Boolean(state?.permissionInfo?.checkedAt);
  const visibleApps = state
    ? [...appEntries.values()].filter(
        (entry) =>
          !search ||
          entry.name.toLowerCase().includes(search.toLowerCase()) ||
          state.policy.apps[entry.id] !== undefined,
      )
    : [];
  return (
    <>
      {windows ? (
        <SettingsSection title={t("beta.title")}>
          <SettingsRow
            title={t("beta.windows.unavailable")}
            description={t("beta.windows.description")}
          />
        </SettingsSection>
      ) : (
        <ComputerBetaSettings />
      )}
      <SettingsSection title={t("use.title")} description={t("use.description")}>
        <SettingsRow
          title={t("use.enable")}
          description={enabled ? t("use.enabledDescription") : t("use.disabledDescription")}
          control={
            <Switch
              aria-label={t("use.enableLabel")}
              checked={enabled}
              disabled={busy || !state}
              onCheckedChange={(next) => update({ enabled: Boolean(next) })}
            />
          }
        />
        {error || state?.error ? (
          <SettingsBlock>
            <SettingsNotice tone="error" role="alert">
              {error ?? state?.error}
            </SettingsNotice>
          </SettingsBlock>
        ) : null}
        {state?.policy.enabled ? (
          <>
            <SettingsRow
              title={
                <span className="flex items-center gap-2" role="status">
                  <MousePointer2Icon className="size-3.5 text-muted-foreground" />
                  {state.activity
                    ? t("use.activity.working", {
                        target: state.activity.target,
                        mode: state.activity.mode,
                      })
                    : t("use.activity.waiting")}
                </span>
              }
              description={t("use.activity.description")}
              control={
                <Button size="xs" variant="outline" onClick={() => void run(() => api.stop())}>
                  <SquareIcon className="size-3" />
                  {t("use.stopAll")}
                </Button>
              }
            />
            <SettingsRow
              title={t(windows ? "use.permissions.windowsTitle" : "use.permissions.title")}
              description={
                windows
                  ? t("use.permissions.windowsDescription")
                  : state.permissionInfo?.development
                    ? t("use.permissions.development", { app: state.permissionInfo.appName })
                    : t("use.permissions.description")
              }
              status={
                windows ? (
                  <span role="status">
                    {t(
                      !permissionChecked
                        ? "use.permissions.windowsNotChecked"
                        : state.helperAvailable
                          ? "use.permissions.windowsResponded"
                          : "use.permissions.windowsUnavailable",
                    )}
                  </span>
                ) : state.permissionInfo?.error ? (
                  <span role="alert" className="text-destructive-foreground">
                    {state.permissionInfo.error}
                  </span>
                ) : undefined
              }
              control={
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      permissionCheckRequested.current = true;
                      setState(await api.checkPermissions());
                    })
                  }
                >
                  {t(windows ? "use.permissions.windowsCheck" : "use.permissions.check")}
                </Button>
              }
            >
              {windows ? null : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      [t("use.permissions.accessibility"), "accessibility"],
                      [t("use.permissions.screenRecording"), "screenRecording"],
                    ] as const
                  ).map(([label, kind]) => (
                    <button
                      key={kind}
                      type="button"
                      disabled={busy}
                      onClick={() => requestPermission(kind)}
                      className="flex items-center justify-between gap-2 rounded-[min(var(--radius-md),0.5rem)] bg-muted/50 px-2.5 py-2 text-left text-xs text-foreground outline-hidden transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                    >
                      {label}{" "}
                      <PermissionStatusBadge status={state[kind]} checked={permissionChecked} />
                    </button>
                  ))}
                </div>
              )}
            </SettingsRow>
            <SettingsRow
              title={t("use.foreground.title")}
              description={t("use.foreground.description")}
              control={
                <Switch
                  aria-label={t("use.foreground.title")}
                  checked={state.policy.foregroundEnabled}
                  disabled={busy}
                  onCheckedChange={(next) => update({ foregroundEnabled: Boolean(next) })}
                />
              }
            />
          </>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title={t("browser.title")}
        description={
          state?.policy.enabled ? t("browser.description") : t("browser.descriptionDisabled")
        }
        headerAction={
          state?.policy.enabled ? (
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground hover:text-foreground"
              onClick={() =>
                void run(async () => {
                  setExtensionDirectory(await api.showExtension());
                })
              }
            >
              <FolderOpenIcon />
              {t("browser.showExtensionFolder")}
            </Button>
          ) : null
        }
        bare={!state?.policy.enabled}
      >
        {state?.policy.enabled ? (
          <>
            {BROWSERS.map((browser) => {
              const connected = state.connectedBrowsers.includes(browser.id);
              return (
                <SettingsRow
                  key={browser.id}
                  title={
                    <span className="flex items-center gap-2">
                      {browser.name}
                      <Badge
                        size="sm"
                        variant={
                          browser.id === "ryco" ? "outline" : connected ? "success" : "outline"
                        }
                      >
                        {browser.id === "ryco"
                          ? t("browser.builtIn")
                          : connected
                            ? t("browser.connected")
                            : t("browser.notConnected")}
                      </Badge>
                    </span>
                  }
                  control={
                    <>
                      {browser.id !== "ryco" && state.policy.browsers.includes(browser.id) ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              setPairing(JSON.stringify(await api.pairBrowser(browser.id)));
                              setPairingBrowser(browser.id);
                            })
                          }
                        >
                          {t("browser.pair")}
                        </Button>
                      ) : null}
                      <Switch
                        aria-label={t("browser.enableLabel", { browser: browser.name })}
                        checked={state.policy.browsers.includes(browser.id)}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          update({
                            browsers: checked
                              ? [...state.policy.browsers, browser.id]
                              : state.policy.browsers.filter((id) => id !== browser.id),
                          })
                        }
                      />
                    </>
                  }
                />
              );
            })}
            {pairing ? (
              <SettingsBlock className="bg-muted/30">
                <p className="text-[13px] font-medium text-foreground">
                  {t("browser.connect.title")}
                </p>
                <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
                  <li>{t("browser.connect.step1")}</li>
                  <li>{t("browser.connect.step2")}</li>
                  <li>{t("browser.connect.step3")}</li>
                </ol>
                <div className="mt-3 flex flex-wrap gap-2">
                  {pairingBrowser ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void run(() => api.openBrowserSetup(pairingBrowser))}
                    >
                      {t("browser.connect.openExtensions")}
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        setExtensionDirectory(await api.showExtension());
                      })
                    }
                  >
                    {t("browser.connect.showFolder")}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => copyToClipboard(pairing, undefined)}
                  >
                    {t("browser.connect.copyConfig")}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setPairing(null)}>
                    {t("browser.connect.hideConfig")}
                  </Button>
                </div>
                {extensionDirectory ? (
                  <div className="mt-3 flex items-center gap-2">
                    <Input
                      size="sm"
                      aria-label={t("browser.connect.folderPath")}
                      readOnly
                      value={extensionDirectory}
                      className="min-w-0 flex-1 font-mono text-xs"
                      onFocus={(event) => event.currentTarget.select()}
                    />
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => copyToClipboard(extensionDirectory, undefined)}
                    >
                      {t("browser.connect.copyFolderPath")}
                    </Button>
                  </div>
                ) : null}
                <Textarea
                  aria-label={t("browser.connect.configLabel")}
                  readOnly
                  value={pairing}
                  className="mt-3 font-mono text-xs"
                  onFocus={(event) => event.currentTarget.select()}
                />
                <p className="mt-2 text-xs text-muted-foreground">
                  {isCopied ? (
                    <span role="status" className="text-success-foreground">
                      {t("browser.connect.copied")}{" "}
                    </span>
                  ) : null}
                  {t("browser.connect.replaceNote")}
                </p>
              </SettingsBlock>
            ) : null}
          </>
        ) : null}
      </SettingsSection>

      {state?.policy.enabled ? (
        <SettingsSection title={t("apps.title")} description={t("apps.description")}>
          <SettingsBlock>
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  setState(await api.refresh(search || undefined));
                });
              }}
            >
              <Input
                size="sm"
                aria-label={t("apps.findLabel")}
                placeholder={t("apps.findPlaceholder")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="min-w-0 flex-1"
              />
              <Button type="submit" variant="outline" size="sm" disabled={busy}>
                {t("apps.find")}
              </Button>
            </form>
          </SettingsBlock>
          <SettingsBlock flush>
            <ul className="max-h-80 divide-y divide-border/60 overflow-y-auto">
              {visibleApps.map((entry) => (
                <li
                  key={entry.id}
                  className={cn(
                    "flex items-center justify-between gap-4 py-2.5",
                    SETTINGS_INSET_CLASS,
                  )}
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] text-foreground">{entry.name}</p>
                    <p className="truncate text-[11px] text-muted-foreground" title={entry.id}>
                      {entry.id}
                    </p>
                  </div>
                  <SettingsSelect<"ask" | "allow" | "block">
                    ariaLabel={t("apps.accessLabel", { app: entry.name })}
                    width="sm"
                    size="sm"
                    disabled={busy}
                    value={state.policy.apps[entry.id] ?? "ask"}
                    onValueChange={(value) =>
                      update({ apps: { ...state.policy.apps, [entry.id]: value } })
                    }
                    options={[
                      { value: "ask", label: t("apps.access.ask") },
                      { value: "allow", label: t("apps.access.allow") },
                      { value: "block", label: t("apps.access.block") },
                    ]}
                  />
                </li>
              ))}
            </ul>
          </SettingsBlock>
        </SettingsSection>
      ) : null}
    </>
  );
}
