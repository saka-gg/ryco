import { settingsAccountMessages } from "@ryco/client-runtime/i18n/messages/settingsAccount";
import { ArrowUpRightIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import type {
  DesktopHubLaunchConfig,
  HubConnectorStatus,
  HubIdentitySummary,
} from "@ryco/contracts";

import { type Translator, useTranslation } from "../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../i18n/formatters";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

export function canChangeHubFileSecretStore(
  config: DesktopHubLaunchConfig | null,
  identity: HubIdentitySummary | null,
): boolean {
  if (config === null || identity === null || !config.fileSecretStoreFallbackSupported) {
    return false;
  }
  if (identity.enrolled === "none") return true;
  return identity.enrolled === "unknown" && !config.allowFileSecretStore;
}

type AccountTranslator = Translator<typeof settingsAccountMessages.source>;

function fallbackDescription(
  t: AccountTranslator,
  config: DesktopHubLaunchConfig | null,
  identity: HubIdentitySummary | null,
): string {
  if (config === null || identity === null) {
    return t("advanced.fallback.loading");
  }
  if (!config.fileSecretStoreFallbackSupported) {
    return t("advanced.fallback.windows");
  }
  if (identity.enrolled === "active" || identity.enrolled === "pending") {
    return t("advanced.fallback.locked");
  }
  if (identity.enrolled === "unknown") {
    return config.allowFileSecretStore
      ? t("advanced.fallback.unreadableOn")
      : t("advanced.fallback.unreadableOff");
  }
  return t("advanced.fallback.default");
}

function formatQueuedBytes(formatters: LocaleFormatters, bytes: number): string {
  if (bytes < 1024) return `${formatters.number(bytes)} B`;
  const digits = bytes < 10 * 1024 ? 1 : 0;
  return `${formatters.number(bytes / 1024, { minimumFractionDigits: digits, maximumFractionDigits: digits })} KiB`;
}

function diagnosticValues(
  t: AccountTranslator,
  formatters: LocaleFormatters,
  status: HubConnectorStatus | null,
  nowMs: number,
): ReadonlyArray<{ readonly label: string; readonly value: string }> {
  const labels = {
    protocol: t("advanced.diagnostics.protocol"),
    channels: t("advanced.diagnostics.channels"),
    queue: t("advanced.diagnostics.queue"),
    reconnect: t("advanced.diagnostics.reconnect"),
  };
  if (status === null) {
    const loading = t("advanced.diagnostics.loading");
    return [
      { label: labels.protocol, value: loading },
      { label: labels.channels, value: loading },
      { label: labels.queue, value: loading },
      { label: labels.reconnect, value: loading },
    ];
  }
  const protocol =
    status.state === "online" &&
    status.protocolMajor !== undefined &&
    status.protocolMinor !== undefined
      ? `${status.protocolMajor}.${status.protocolMinor}`
      : t("advanced.diagnostics.notNegotiated");
  const reconnect =
    status.nextRetryAt !== undefined
      ? t("advanced.diagnostics.attemptIn", {
          attempt: status.reconnectAttempt ?? 0,
          seconds: Math.max(0, Math.ceil((Date.parse(status.nextRetryAt) - nowMs) / 1000)),
        })
      : status.reconnectAttempt !== undefined
        ? t("advanced.diagnostics.attempt", { attempt: status.reconnectAttempt })
        : t("advanced.diagnostics.notScheduled");
  return [
    { label: labels.protocol, value: protocol },
    { label: labels.channels, value: formatters.number(status.activeChannels) },
    { label: labels.queue, value: formatQueuedBytes(formatters, status.queuedBytes) },
    { label: labels.reconnect, value: reconnect },
  ];
}

export function HubAdvancedOptions({
  config,
  identity,
  status,
  nowMs,
  savingFileFallback,
  configError,
  onFileFallbackChange,
  onOpenGuide,
}: {
  readonly config: DesktopHubLaunchConfig | null;
  readonly identity: HubIdentitySummary | null;
  readonly status: HubConnectorStatus | null;
  readonly nowMs: number;
  readonly savingFileFallback: boolean;
  readonly configError: string | null;
  readonly onFileFallbackChange: (enabled: boolean) => void;
  readonly onOpenGuide: () => void;
}) {
  const t = useTranslation(settingsAccountMessages);
  const formatters = useLocaleFormatters();
  const [open, setOpen] = useState(false);
  const canChangeFallback = canChangeHubFileSecretStore(config, identity);
  const diagnostics = diagnosticValues(t, formatters, status, nowMs);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group flex w-full items-center justify-between gap-4 border-t border-border/60 px-4 py-3.5 text-left transition-colors hover:bg-muted/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5">
        <span>
          <span className="block text-[13px] font-semibold tracking-[-0.01em] text-foreground">
            {open ? t("advanced.hide") : t("advanced.show")}
          </span>
          <span className="mt-1 block text-xs text-muted-foreground/80">
            {t("advanced.summary")}
          </span>
          {configError ? (
            <span className="mt-1 block text-[11px] text-destructive">{configError}</span>
          ) : null}
        </span>
        <ChevronDownIcon
          className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden
        />
      </CollapsibleTrigger>

      <CollapsiblePanel className="motion-reduce:transition-none">
        <div className="border-t border-border/60 bg-muted/10">
          <SettingsRow
            title={t("advanced.fallback.title")}
            description={fallbackDescription(t, config, identity)}
            status={t("advanced.fallback.status")}
            control={
              <Switch
                checked={config?.allowFileSecretStore ?? false}
                disabled={!canChangeFallback || savingFileFallback}
                onCheckedChange={(checked) => onFileFallbackChange(Boolean(checked))}
                aria-label={t("advanced.fallback.label")}
              />
            }
          />

          <SettingsRow
            title={t("advanced.startup.title")}
            description={t("advanced.startup.description")}
            status={t("advanced.startup.status")}
          />

          <SettingsRow
            title={t("advanced.cli.title")}
            description={t("advanced.cli.description")}
            status={t("advanced.cli.status")}
          >
            <div className="pb-3.5 pt-3">
              <pre className="overflow-x-auto rounded-lg border border-border/60 bg-background/70 px-3 py-2.5 font-mono text-[11px] leading-5 text-foreground">
                <code>
                  {
                    // oxlint-disable-next-line ryco/no-untranslated-text -- shell commands
                    'ryco serve \\\n  --hub-connector-enabled \\\n  --hub-origin https://app.ryco.space \\\n  --hub-node-name "Build node"\n\n# Optional on supported POSIX hosts\nryco serve --hub-allow-file-secret-store'
                  }
                </code>
              </pre>
            </div>
          </SettingsRow>

          <SettingsRow
            title={t("advanced.diagnostics.title")}
            description={t("advanced.diagnostics.description")}
            control={
              <Button size="xs" variant="outline" onClick={onOpenGuide}>
                {t("advanced.diagnostics.openGuide")}
                <ArrowUpRightIcon className="size-3" />
              </Button>
            }
          >
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 pb-3.5 pt-3 sm:grid-cols-4">
              {diagnostics.map((item) => (
                <div key={item.label} className="min-w-0">
                  <dt className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground/65">
                    {item.label}
                  </dt>
                  <dd className="mt-1 truncate font-mono text-[11px] text-foreground">
                    {item.value}
                  </dd>
                </div>
              ))}
            </dl>
          </SettingsRow>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
