import { settingsDiagnosticsMessages } from "@ryco/client-runtime/i18n/messages/settingsDiagnostics";
import { WS_METHODS, type DiagnosticsSnapshot, type DiagnosticsSpan } from "@ryco/contracts";
import { PauseIcon, PlayIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useSavedEnvironmentRuntimeStore } from "../../environments/runtime";
import { readEnvironmentApi } from "../../environmentApi";
import { ensureLocalApi } from "../../localApi";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { cn } from "../../lib/utils";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useSlowRpcAckRequests } from "../../rpc/requestLatencyState";
import { useTierOverrideStore, type PresentationTierOverride } from "../../tierOverrideStore";
import { useSettingsEditingScope, useSettingsTarget } from "../../settingsTarget";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { useDiagnosticsCapability } from "./useDiagnosticsCapability";
import { createDiagnosticsRefresh } from "./diagnosticsRefresh";
import { ResourceTelemetryDiagnostics } from "./ResourceTelemetryDiagnostics";
import { ProcessDiagnosticsSection } from "./ProcessDiagnosticsSection";
import { DetailedTraceDiagnostics, DiagnosticsTraceId } from "./DetailedTraceDiagnostics";
import { DiagnosticsSupportSections } from "./DiagnosticsPanel";
import { EventLoopStallsDiagnostics } from "./EventLoopStallsDiagnostics";
import { NotificationsTestSection } from "./NotificationsTestSection";
import { SettingsPageContainer, SettingsSection, SettingsToolbar } from "./settingsLayout";
import {
  diagnosticsFormat,
  type DiagnosticsFormat,
  durationBucketSeries,
  isDiagnosticsSpanFailure,
  resourceCpuSeries,
  resourceMemorySeries,
  topSpanSeries,
} from "./DiagnosticsSettings.logic";
import { errorMessage } from "~/lib/errorMessage";

const POLL_INTERVAL_MS = 5_000;

function useDiagnosticsFormat(): DiagnosticsFormat {
  const t = useTranslation(settingsDiagnosticsMessages);
  const formatters = useLocaleFormatters();
  return useMemo(() => diagnosticsFormat(t, formatters), [t, formatters]);
}

interface SeriesPoint {
  readonly label: string;
  readonly value: number;
}

function MiniLineChart({
  points,
  formatValue,
}: {
  points: ReadonlyArray<SeriesPoint>;
  formatValue: (value: number) => string;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  const width = 320;
  const height = 96;
  const path = useMemo(() => {
    if (points.length === 0) return "";
    const max = Math.max(...points.map((point) => point.value), 1);
    return points
      .map((point, index) => {
        const x = points.length === 1 ? width : (index / (points.length - 1)) * width;
        const y = height - (point.value / max) * (height - 12) - 6;
        return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(" ");
  }, [points]);
  const latest = points.at(-1)?.value ?? 0;

  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span className="font-mono text-[11px] text-muted-foreground/70">
          {t("chart.samples", { count: points.length })}
        </span>
        <span className="font-mono text-xs text-foreground">{formatValue(latest)}</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-24 w-full overflow-visible text-info"
        role="img"
        aria-label={t("chart.label")}
      >
        <path
          d={path}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
        <line x1="0" y1={height - 1} x2={width} y2={height - 1} className="stroke-border" />
      </svg>
    </div>
  );
}

function BarList({
  points,
  formatValue = String,
}: {
  points: ReadonlyArray<SeriesPoint>;
  formatValue?: (value: number) => string;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  const max = Math.max(...points.map((point) => point.value), 1);
  if (points.length === 0) {
    return <p className="px-4 sm:px-5 py-4 text-muted-foreground text-sm">{t("common.noData")}</p>;
  }

  return (
    <div className="divide-y divide-border/60">
      {points.map((point) => (
        <div
          key={point.label}
          className="grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-3 px-4 sm:px-5 py-2.5"
        >
          <div className="min-w-0">
            <div className="mb-1 truncate text-[12px] font-medium">{point.label}</div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-info"
                style={{ width: `${Math.max(4, (point.value / max) * 100)}%` }}
              />
            </div>
          </div>
          <div className="text-right font-mono text-[11px] text-muted-foreground">
            {formatValue(point.value)}
          </div>
        </div>
      ))}
    </div>
  );
}

function OverviewMetric({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string | undefined;
}) {
  return (
    <div className="min-w-0 border-r border-b border-border/60 px-4 py-3 sm:px-5">
      <div className="truncate text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 truncate text-[15px] font-semibold tracking-tight text-foreground tabular-nums">
        {value}
      </div>
      {detail ? (
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{detail}</div>
      ) : null}
    </div>
  );
}

function EvidenceRow({
  label,
  value,
  detail,
}: {
  readonly label: string;
  readonly value: string;
  readonly detail: string;
}) {
  return (
    <div className="grid gap-1 border-border/60 border-t px-4 py-3 first:border-t-0 sm:grid-cols-[11rem_minmax(0,1fr)] sm:px-5">
      <div className="text-[12px] font-medium text-foreground">{label}</div>
      <div className="min-w-0">
        <div className="font-mono text-[12px] text-foreground">{value}</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">{detail}</div>
      </div>
    </div>
  );
}

function RawDetails({ value }: { value: unknown }) {
  const t = useTranslation(settingsDiagnosticsMessages);
  return (
    <details className="group">
      <summary className="cursor-pointer select-none text-[11px] text-muted-foreground hover:text-foreground">
        {t("common.raw")}
      </summary>
      <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted/60 p-3 text-[11px] leading-relaxed">
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}

function SpanRows({
  spans,
  showTraceId = false,
}: {
  spans: ReadonlyArray<DiagnosticsSpan>;
  showTraceId?: boolean;
}) {
  const { t, duration, relative } = useDiagnosticsFormat();
  if (spans.length === 0) {
    return <p className="px-4 sm:px-5 py-4 text-muted-foreground text-sm">{t("spans.none")}</p>;
  }
  return (
    <div className="divide-y divide-border/60">
      {spans.slice(0, 10).map((span) => (
        <div
          key={span.id}
          className="grid gap-2 px-4 sm:px-5 py-3 sm:grid-cols-[minmax(0,1fr)_6rem_5rem] sm:items-start"
        >
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13px] font-medium">{span.name}</span>
              <Badge
                size="sm"
                variant={isDiagnosticsSpanFailure(span.status) ? "error" : "outline"}
              >
                {span.status}
              </Badge>
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
              {span.source} / {span.kind} / {span.spanId}
            </div>
            {showTraceId ? <DiagnosticsTraceId value={span.traceId} /> : null}
            {span.failureMessage && isDiagnosticsSpanFailure(span.status) ? (
              <div className="mt-1 line-clamp-2 text-[11px] text-destructive">
                {span.failureMessage}
              </div>
            ) : null}
            <div className="mt-2">
              <RawDetails value={span} />
            </div>
          </div>
          <div className="font-mono text-[11px] text-muted-foreground sm:text-right">
            {duration(span.durationMs)}
          </div>
          <div className="font-mono text-[11px] text-muted-foreground sm:text-right">
            {relative(span.endTime)}
          </div>
        </div>
      ))}
    </div>
  );
}

function ResourceHistorySection({
  memorySeries,
  cpuSeries,
}: {
  readonly memorySeries: ReadonlyArray<SeriesPoint>;
  readonly cpuSeries: ReadonlyArray<SeriesPoint>;
}) {
  const { t, bytes, percent } = useDiagnosticsFormat();
  return (
    <SettingsSection title={t("resourceHistory.title")}>
      <div className="grid gap-0 divide-y divide-border/60 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <div className="min-w-0 p-4">
          <div className="mb-1 text-[12px] font-semibold">{t("resourceHistory.memory")}</div>
          <MiniLineChart points={memorySeries} formatValue={bytes} />
        </div>
        <div className="min-w-0 p-4">
          <div className="mb-1 text-[12px] font-semibold">{t("resourceHistory.cpu")}</div>
          <MiniLineChart points={cpuSeries} formatValue={percent} />
        </div>
      </div>
    </SettingsSection>
  );
}

function TracingDiagnosticsSection({
  snapshot,
  showTraceId = false,
}: {
  readonly snapshot: DiagnosticsSnapshot | null;
  readonly showTraceId?: boolean;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  return (
    <SettingsSection title={t("tracing.title")}>
      <div className="grid gap-0 divide-y divide-border/60 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <div className="min-w-0">
          <div className="border-border/60 border-b px-4 sm:px-5 py-2 text-[12px] font-semibold">
            {t("tracing.topSpans")}
          </div>
          <BarList points={topSpanSeries(snapshot?.tracing.topSpanNames ?? [])} />
        </div>
        <div className="min-w-0">
          <div className="border-border/60 border-b px-4 sm:px-5 py-2 text-[12px] font-semibold">
            {t("tracing.durationBuckets")}
          </div>
          <BarList points={durationBucketSeries(snapshot?.tracing.durationBuckets ?? [])} />
        </div>
      </div>
      <div className="border-border/60 border-t">
        <div className="border-border/60 border-b px-4 sm:px-5 py-2 text-[12px] font-semibold">
          {t("tracing.slowest")}
        </div>
        <SpanRows spans={snapshot?.tracing.slowestSpans ?? []} showTraceId={showTraceId} />
      </div>
    </SettingsSection>
  );
}

function FailuresSection({
  snapshot,
  nowMs,
}: {
  readonly snapshot: DiagnosticsSnapshot | null;
  readonly nowMs: number;
}) {
  const { t, relative } = useDiagnosticsFormat();
  return (
    <SettingsSection title={t("failures.title")}>
      <div className="divide-y divide-border/60">
        {(snapshot?.failures.latest ?? []).slice(0, 8).map((failure) => (
          <div
            key={failure.id}
            className="grid gap-2 px-4 sm:px-5 py-3 sm:grid-cols-[minmax(0,1fr)_6rem]"
          >
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <Badge size="sm" variant="error">
                  {failure.category}
                </Badge>
                <span className="truncate text-[13px] font-medium">{failure.message}</span>
              </div>
              <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                {failure.source} / {failure.signature}
              </div>
              <div className="mt-2">
                <RawDetails value={failure.raw ?? failure} />
              </div>
            </div>
            <div className="font-mono text-[11px] text-muted-foreground sm:text-right">
              {relative(failure.occurredAt, nowMs)}
            </div>
          </div>
        ))}
        {snapshot && snapshot.failures.latest.length === 0 ? (
          <p className="px-4 sm:px-5 py-4 text-muted-foreground text-sm">{t("failures.none")}</p>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function LiveActivitySection({
  snapshot,
  slowRpcAcks,
  nowMs,
}: {
  readonly snapshot: DiagnosticsSnapshot | null;
  readonly slowRpcAcks: ReturnType<typeof useSlowRpcAckRequests>;
  readonly nowMs: number;
}) {
  const { t, relative } = useDiagnosticsFormat();
  return (
    <SettingsSection title={t("live.title")}>
      <div className="grid gap-0 divide-y divide-border/60 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <div className="min-w-0">
          <div className="border-border/60 border-b px-4 sm:px-5 py-2 text-[12px] font-semibold">
            {t("live.providers")}
          </div>
          <div className="divide-y divide-border/60">
            {(snapshot?.liveProcesses.providers ?? []).map((provider) => (
              <div
                key={provider.instanceId}
                className="flex min-w-0 items-center justify-between gap-3 px-4 sm:px-5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium">
                    {provider.displayName ?? provider.instanceId}
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">
                    {provider.driver}
                  </div>
                </div>
                <Badge
                  size="sm"
                  variant={
                    provider.status === "error"
                      ? "error"
                      : provider.status === "warning"
                        ? "warning"
                        : "outline"
                  }
                >
                  {provider.status}
                </Badge>
              </div>
            ))}
          </div>
        </div>
        <div className="min-w-0">
          <div className="border-border/60 border-b px-4 sm:px-5 py-2 text-[12px] font-semibold">
            {t("live.terminals")}
          </div>
          <div className="divide-y divide-border/60">
            {(snapshot?.liveProcesses.terminals ?? []).map((terminal) => (
              <div
                key={`${terminal.threadId}:${terminal.terminalId}`}
                className="px-4 sm:px-5 py-2.5"
              >
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <span className="truncate text-[13px] font-medium">{terminal.terminalId}</span>
                  <Badge size="sm" variant={terminal.status === "error" ? "error" : "outline"}>
                    {terminal.status}
                  </Badge>
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                  {t(
                    terminal.hasRunningSubprocess
                      ? "live.terminalSubprocess"
                      : "live.terminalNoSubprocess",
                    { pid: terminal.pid ?? t("common.notAvailable") },
                  )}
                </div>
              </div>
            ))}
            {slowRpcAcks.map((request) => (
              <div key={request.requestId} className="px-4 sm:px-5 py-2.5">
                <div className="truncate text-[13px] font-medium">{request.tag}</div>
                <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                  {t("live.slowAck", { time: relative(request.startedAt, nowMs) })}
                </div>
              </div>
            ))}
            {(snapshot?.liveProcesses.terminals.length ?? 0) === 0 && slowRpcAcks.length === 0 ? (
              <p className="px-4 sm:px-5 py-4 text-muted-foreground text-sm">{t("live.none")}</p>
            ) : null}
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}

function LegacyDiagnosticsSections({
  snapshot,
  memorySeries,
  cpuSeries,
  slowRpcAcks,
  latestFailure,
  nowMs,
}: {
  readonly snapshot: DiagnosticsSnapshot | null;
  readonly memorySeries: ReadonlyArray<SeriesPoint>;
  readonly cpuSeries: ReadonlyArray<SeriesPoint>;
  readonly slowRpcAcks: ReturnType<typeof useSlowRpcAckRequests>;
  readonly latestFailure: string;
  readonly nowMs: number;
}) {
  const { t, bytes, duration, percent, relative } = useDiagnosticsFormat();
  const notAvailable = t("common.notAvailable");
  return (
    <>
      <SettingsSection title={t("overview.title")}>
        <div className="-mr-px -mb-px grid sm:grid-cols-2 lg:grid-cols-3">
          <OverviewMetric
            label={t("overview.uptime")}
            value={snapshot ? duration(snapshot.uptimeMs) : notAvailable}
            detail={
              snapshot
                ? t("overview.started", { time: relative(snapshot.serverStartedAt, nowMs) })
                : undefined
            }
          />
          <OverviewMetric
            label={t("overview.memory")}
            value={snapshot ? bytes(snapshot.resources.current.memory.rssBytes) : notAvailable}
            detail={
              snapshot
                ? t("overview.heapUsed", {
                    size: bytes(snapshot.resources.current.memory.heapUsedBytes),
                  })
                : undefined
            }
          />
          <OverviewMetric
            label={t("overview.cpu")}
            value={
              snapshot ? percent(snapshot.resources.current.cpu.utilizationPercent) : notAvailable
            }
            detail={
              snapshot?.resources.current.eventLoopDelayMs !== undefined
                ? t("overview.eventLoopDelay", {
                    duration: duration(snapshot.resources.current.eventLoopDelayMs),
                  })
                : undefined
            }
          />
          <OverviewMetric
            label={t("overview.activity")}
            value={t("overview.providers", {
              count:
                snapshot?.liveProcesses.providers.filter((provider) => provider.enabled).length ??
                0,
            })}
            detail={t("overview.terminalSessions", {
              count: snapshot?.liveProcesses.terminals.length ?? 0,
            })}
          />
          <OverviewMetric
            label={t("overview.tracing")}
            value={t("overview.spans", { count: snapshot?.tracing.retainedSpanCount ?? 0 })}
            detail={
              snapshot
                ? t("overview.fileTail", { size: snapshot.limits.fileTailBytes / 1024 })
                : undefined
            }
          />
          <OverviewMetric label={t("overview.latestFailure")} value={latestFailure} />
        </div>
      </SettingsSection>

      <ResourceHistorySection memorySeries={memorySeries} cpuSeries={cpuSeries} />
      <TracingDiagnosticsSection snapshot={snapshot} />
      <FailuresSection snapshot={snapshot} nowMs={nowMs} />
      <LiveActivitySection snapshot={snapshot} slowRpcAcks={slowRpcAcks} nowMs={nowMs} />
    </>
  );
}

function DiagnosticsWarnings({
  snapshot,
  error,
}: {
  snapshot: DiagnosticsSnapshot | null;
  error: string | null;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  if (!error && (!snapshot || snapshot.warnings.length === 0)) return null;

  return (
    <Alert variant={error ? "error" : "warning"}>
      <TriangleAlertIcon />
      <AlertTitle>{error ? t("warnings.refreshFailed") : t("warnings.title")}</AlertTitle>
      <AlertDescription>
        {error ? <span>{error}</span> : null}
        {snapshot?.warnings.slice(0, 4).map((warning) => (
          <span key={`${warning.code}:${warning.source ?? ""}`}>
            {warning.message}
            {warning.count ? ` (${warning.count})` : ""}
          </span>
        ))}
      </AlertDescription>
    </Alert>
  );
}

const TIER_PREVIEW_OPTIONS: ReadonlyArray<{
  labelKey: "tier.auto" | "tier.phone" | "tier.desktop";
  value: PresentationTierOverride | null;
}> = [
  { labelKey: "tier.auto", value: null },
  { labelKey: "tier.phone", value: "phone" },
  { labelKey: "tier.desktop", value: "desktop" },
];

/**
 * Development/QA-only preview override for the presentation tier. Rendered
 * exclusively behind `import.meta.env.DEV`, so production builds tree-shake
 * this section away. Forcing the tier only changes the tier signal and the
 * root `data-tier` attribute; it never touches `prefers-color-scheme`,
 * `display-mode`, reduced motion, PWA lifecycle, or capability logic.
 */
export function TierPreviewSection() {
  const t = useTranslation(settingsDiagnosticsMessages);
  const override = useTierOverrideStore((state) => state.override);
  const setOverride = useTierOverrideStore((state) => state.setOverride);
  const tier = usePresentationTier();

  return (
    <SettingsSection title={t("tier.title")}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={t("tier.title")}
        >
          {TIER_PREVIEW_OPTIONS.map((option) => (
            <Button
              key={option.labelKey}
              size="xs"
              variant={override === option.value ? "secondary" : "outline"}
              aria-pressed={override === option.value}
              onClick={() => setOverride(option.value)}
            >
              {t(option.labelKey)}
            </Button>
          ))}
        </div>
        <span className="font-mono text-[11px] text-muted-foreground">
          {t("tier.effective", { tier })}
        </span>
      </div>
      <p className="border-border/60 border-t px-4 py-2.5 text-[11px] text-muted-foreground sm:px-5">
        {t("tier.note")}
      </p>
    </SettingsSection>
  );
}

export type DiagnosticsPresentation = "performance" | "phone-legacy";

export function DiagnosticsSettings({
  presentation = "performance",
}: {
  readonly presentation?: DiagnosticsPresentation;
}) {
  const settingsTarget = useSettingsTarget();
  const scope = useSettingsEditingScope();
  if (scope === "client")
    return (
      <SettingsPageContainer>
        <NotificationsTestSection />
        {import.meta.env.DEV ? <TierPreviewSection /> : null}
      </SettingsPageContainer>
    );
  return (
    <DiagnosticsSettingsContent
      key={settingsTarget?.environmentId ?? "local"}
      presentation={presentation}
    />
  );
}

function DiagnosticsSettingsContent({
  presentation,
}: {
  readonly presentation: DiagnosticsPresentation;
}) {
  const format = useDiagnosticsFormat();
  const { t, bytes, duration, percent, relative } = format;
  const notAvailable = t("common.notAvailable");
  const settingsTarget = useSettingsTarget();
  const scope = useSettingsEditingScope();
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [paused, setPaused] = useState(false);
  const refreshRef = useRef<(() => Promise<void>) | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const slowRpcAcks = useSlowRpcAckRequests();
  const environmentRuntimeById = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const nowMs = Date.now();
  const readCapability = useDiagnosticsCapability(WS_METHODS.serverGetDiagnosticsSnapshot);
  const targetEnvironmentId = settingsTarget?.environmentId;
  const targetLabel = settingsTarget?.nodeLabel;

  const refresh = useCallback(async (_allowHidden = false) => {
    await refreshRef.current?.();
  }, []);

  useEffect(() => {
    setSnapshot(null);
    setError(null);
    setLoading(true);
    if (!readCapability.allowed) {
      setError(readCapability.reason);
      setLoading(false);
      return;
    }
    const controller = createDiagnosticsRefresh({
      fetch: async () => {
        const server = targetEnvironmentId
          ? readEnvironmentApi(targetEnvironmentId)?.server
          : ensureLocalApi().server;
        if (!server)
          throw new Error(
            targetLabel
              ? t("error.unavailableOn", { target: targetLabel })
              : t("error.unavailable"),
          );
        return server.getDiagnosticsSnapshot();
      },
      onSuccess: (next) => {
        setSnapshot(next);
        setError(null);
      },
      onError: (refreshError) => setError(errorMessage(refreshError, t("error.refreshFailed"))),
      onLoading: setLoading,
    });
    refreshRef.current = controller.refresh;
    const poll = () => {
      if (!pausedRef.current && document.visibilityState === "visible") void controller.refresh();
    };
    poll();
    const intervalId = window.setInterval(poll, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.dispose();
      refreshRef.current = null;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [targetEnvironmentId, targetLabel, readCapability.allowed, readCapability.reason, t]);

  useEffect(() => {
    if (!paused && document.visibilityState === "visible") void refresh();
  }, [paused, refresh]);

  const memorySeries = useMemo(
    () => resourceMemorySeries(snapshot?.resources.history ?? []),
    [snapshot],
  );
  const cpuSeries = useMemo(() => resourceCpuSeries(snapshot?.resources.history ?? []), [snapshot]);
  const latestFailure = snapshot
    ? (snapshot.failures.latest[0]?.message ?? t("failures.noneShort"))
    : t("common.noSnapshot");
  const activeProviderCount =
    snapshot?.liveProcesses.providers.filter((provider) => provider.enabled).length ?? 0;
  const activeTerminalCount =
    snapshot?.liveProcesses.terminals.filter(
      (terminal) => terminal.status === "starting" || terminal.status === "running",
    ).length ?? 0;
  const environmentConnectionStates = Object.values(environmentRuntimeById);
  const connectedEnvironmentCount = environmentConnectionStates.filter(
    (runtime) => runtime.connectionState === "connected",
  ).length;
  const connectingEnvironmentCount = environmentConnectionStates.filter(
    (runtime) => runtime.connectionState === "connecting",
  ).length;
  const websocketState =
    environmentConnectionStates.length === 0
      ? t("ws.none")
      : [
          t("ws.connected", { count: connectedEnvironmentCount }),
          connectingEnvironmentCount > 0
            ? t("ws.connecting", { count: connectingEnvironmentCount })
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
  const slowestServerSpan =
    snapshot?.tracing.slowestSpans.find((span) => span.source === "server") ?? null;
  const latestSlowRpc = slowRpcAcks[0] ?? null;
  const performance = snapshot?.performance ?? null;
  const turnQuiescenceAvgMs = performance?.local.turnQuiescenceAvgMs ?? null;
  const checkpointDurationP95Ms = performance?.local.checkpointDurationP95Ms ?? null;
  const latestThreadSnapshotDurationMs = performance?.local.latestThreadSnapshotDurationMs ?? null;
  const threadSnapshotDurationP95Ms = performance?.local.threadSnapshotDurationP95Ms ?? null;

  return (
    <SettingsPageContainer>
      <SettingsToolbar
        actions={
          <>
            <Button
              size="xs"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setPaused((value) => !value)}
            >
              {paused ? <PlayIcon className="size-3.5" /> : <PauseIcon className="size-3.5" />}
              {paused ? t("toolbar.resume") : t("toolbar.pause")}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => void refresh(true)}
              disabled={loading}
            >
              <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
              {t("common.refresh")}
            </Button>
          </>
        }
      >
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              paused ? "bg-muted-foreground/50" : snapshot ? "bg-success" : "bg-warning",
            )}
          />
          {snapshot
            ? t(paused ? "toolbar.paused" : "toolbar.live", {
                time: relative(snapshot.generatedAt, nowMs),
              })
            : t("toolbar.waiting")}
        </span>
      </SettingsToolbar>

      <DiagnosticsWarnings snapshot={snapshot} error={error} />

      {import.meta.env.DEV && presentation === "phone-legacy" ? <TierPreviewSection /> : null}

      {presentation === "phone-legacy" ? (
        <LegacyDiagnosticsSections
          snapshot={snapshot}
          memorySeries={memorySeries}
          cpuSeries={cpuSeries}
          slowRpcAcks={slowRpcAcks}
          latestFailure={latestFailure}
          nowMs={nowMs}
        />
      ) : (
        <>
          <ResourceTelemetryDiagnostics
            key={`telemetry:${targetEnvironmentId ?? "local"}`}
            telemetry={snapshot?.telemetry}
            paused={paused}
            refresh={refresh}
          />
          <ProcessDiagnosticsSection
            key={targetEnvironmentId ?? "local"}
            snapshot={snapshot}
            refresh={refresh}
          />
          <DetailedTraceDiagnostics snapshot={snapshot} nowMs={nowMs} />
          <TracingDiagnosticsSection snapshot={snapshot} showTraceId />
          <FailuresSection snapshot={snapshot} nowMs={nowMs} />
          <LiveActivitySection snapshot={snapshot} slowRpcAcks={slowRpcAcks} nowMs={nowMs} />
          <SettingsSection title={t("performance.title")}>
            <div className="-mr-px -mb-px grid sm:grid-cols-2 lg:grid-cols-3">
              <OverviewMetric
                label={t("performance.backendCpu")}
                value={
                  snapshot
                    ? percent(snapshot.resources.current.cpu.utilizationPercent)
                    : notAvailable
                }
                detail={
                  snapshot
                    ? t("performance.processUptime", { duration: duration(snapshot.uptimeMs) })
                    : undefined
                }
              />
              <OverviewMetric
                label={t("performance.rssHeap")}
                value={snapshot ? bytes(snapshot.resources.current.memory.rssBytes) : notAvailable}
                detail={
                  snapshot
                    ? t("overview.heapUsed", {
                        size: bytes(snapshot.resources.current.memory.heapUsedBytes),
                      })
                    : undefined
                }
              />
              <OverviewMetric
                label={t("performance.eventLoopDelay")}
                value={
                  snapshot?.resources.current.eventLoopDelayMs !== undefined
                    ? duration(snapshot.resources.current.eventLoopDelayMs)
                    : notAvailable
                }
                detail={t("performance.measuredOnce")}
              />
              <OverviewMetric
                label={t("performance.providersTerminals")}
                value={t("performance.enabledProviders", { count: activeProviderCount })}
                detail={t("performance.activeTerminals", { count: activeTerminalCount })}
              />
              <OverviewMetric
                label={t("performance.turnQuiescence")}
                value={
                  turnQuiescenceAvgMs === null
                    ? t("common.noSamples")
                    : duration(turnQuiescenceAvgMs)
                }
                detail={t("performance.rollingAverage")}
              />
              <OverviewMetric
                label={t("performance.checkpointDuration")}
                value={
                  checkpointDurationP95Ms === null
                    ? t("common.noSamples")
                    : duration(checkpointDurationP95Ms)
                }
                detail={t("performance.rollingP95")}
              />
              <OverviewMetric
                label={t("performance.wsState")}
                value={websocketState}
                detail={t("performance.reconnects", {
                  count: performance?.local.wsReconnectCount ?? 0,
                })}
              />
              <OverviewMetric
                label={t("performance.threadSnapshot")}
                value={
                  latestThreadSnapshotDurationMs === null
                    ? t("common.noSamples")
                    : duration(latestThreadSnapshotDurationMs)
                }
                detail={
                  threadSnapshotDurationP95Ms === null
                    ? t("performance.latestSubscription")
                    : t("performance.durationP95", {
                        duration: duration(threadSnapshotDurationP95Ms),
                      })
                }
              />
              <OverviewMetric label={t("overview.latestFailure")} value={latestFailure} />
            </div>
          </SettingsSection>

          <EventLoopStallsDiagnostics snapshot={snapshot} nowMs={nowMs} />

          <SettingsSection title={t("slow.title")}>
            <EvidenceRow
              label={t("performance.threadSnapshot")}
              value={
                latestThreadSnapshotDurationMs === null
                  ? t("slow.noThreadTiming")
                  : t("slow.latest", { duration: duration(latestThreadSnapshotDurationMs) })
              }
              detail={
                threadSnapshotDurationP95Ms === null
                  ? t("slow.replayNote")
                  : t("slow.replayNoteWithP95", { duration: duration(threadSnapshotDurationP95Ms) })
              }
            />
            <EvidenceRow
              label={t("slow.queue")}
              value={
                performance
                  ? t("slow.queued", {
                      count:
                        performance.queues.runtimeDepthTotal +
                        performance.queues.liveBufferDepthTotal,
                    })
                  : t("common.noSnapshot")
              }
              detail={
                performance
                  ? t("slow.queueDetail", {
                      runtime: performance.queues.runtimeHighWaterMax,
                      liveBuffer: performance.queues.liveBufferHighWaterMax,
                      overflows: performance.queues.liveBufferOverflowCount,
                      replayDepth: performance.queues.replayDepthMax,
                      replayLag: performance.queues.replayLagMax,
                      dropped: performance.queues.providerLogDroppedRecords,
                    })
                  : t("slow.queueEmpty")
              }
            />
            <EvidenceRow
              label={t("slow.serverStage")}
              value={
                slowestServerSpan
                  ? `${slowestServerSpan.name} · ${duration(slowestServerSpan.durationMs)}`
                  : t("slow.noSpans")
              }
              detail={
                slowestServerSpan
                  ? t("slow.serverSpanCompleted", {
                      time: relative(slowestServerSpan.endTime, nowMs),
                    })
                  : t("slow.noServerStage")
              }
            />
            <EvidenceRow
              label={t("slow.clientRpc")}
              value={latestSlowRpc?.tag ?? t("slow.noSlowRpc")}
              detail={
                latestSlowRpc
                  ? t("slow.rpcDetail", {
                      threshold: duration(latestSlowRpc.thresholdMs),
                      time: relative(latestSlowRpc.startedAt, nowMs),
                    })
                  : t("slow.rpcNote")
              }
            />
            <EvidenceRow
              label={t("slow.reconnect")}
              value={websocketState}
              detail={t("slow.reconnectDetail", {
                count: performance?.local.wsReconnectCount ?? 0,
              })}
            />
            <EvidenceRow
              label={t("slow.recentFailure")}
              value={snapshot?.failures.latest[0]?.message ?? t("slow.noFailures")}
              detail={
                snapshot?.failures.latest[0]
                  ? `${snapshot.failures.latest[0].source} · ${relative(snapshot.failures.latest[0].occurredAt, nowMs)}`
                  : t("slow.noFailureEvidence")
              }
            />
            <EvidenceRow
              label={t("slow.tracePersistence")}
              value={
                performance?.traceSink
                  ? t("slow.buffered", { size: bytes(performance.traceSink.bufferedBytes) })
                  : t("slow.healthUnavailable")
              }
              detail={
                performance?.traceSink
                  ? t("slow.traceSinkDetail", {
                      cap: bytes(performance.traceSink.maxBufferedBytes),
                      dropped: performance.traceSink.droppedRecords,
                      failures: performance.traceSink.writeFailures,
                      delay: duration(performance.traceSink.retryDelayMs),
                    })
                  : t("slow.noTraceSink")
              }
            />
          </SettingsSection>

          <ResourceHistorySection memorySeries={memorySeries} cpuSeries={cpuSeries} />
          <DiagnosticsSupportSections snapshot={snapshot} />
          {scope === "all" && <NotificationsTestSection />}
          {import.meta.env.DEV && scope !== "node" ? <TierPreviewSection /> : null}
        </>
      )}
    </SettingsPageContainer>
  );
}
