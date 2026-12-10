import { settingsDiagnosticsMessages } from "@ryco/client-runtime/i18n/messages/settingsDiagnostics";
import {
  WS_METHODS,
  type ResourceTelemetryHistory,
  type ResourceTelemetrySnapshot,
} from "@ryco/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { readEnvironmentApi } from "../../environmentApi";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { useDiagnosticsCapability } from "./useDiagnosticsCapability";
import { ensureLocalApi } from "../../localApi";
import { useSettingsTarget } from "../../settingsTarget";
import { Button } from "../ui/button";
import { SettingsSection } from "./settingsLayout";
import { visibleTelemetryProcesses } from "./ResourceTelemetryDiagnostics.logic";
import { createDiagnosticsRefresh } from "./diagnosticsRefresh";
import { diagnosticsFormat } from "./DiagnosticsSettings.logic";
import { errorMessage } from "~/lib/errorMessage";

const WINDOWS = [
  { id: "5m", windowMs: 300_000, bucketMs: 15_000 },
  { id: "15m", windowMs: 900_000, bucketMs: 30_000 },
  { id: "30m", windowMs: 1_800_000, bucketMs: 60_000 },
  { id: "1h", windowMs: 3_600_000, bucketMs: 120_000 },
] as const;

const GROUP_KEYS = {
  allRyco: "resource.group.allRyco",
  backend: "resource.group.backend",
  electron: "resource.group.electron",
  monitor: "resource.group.monitor",
} as const;

const POWER_KEYS = {
  idleState: "power.idleState",
  idleSeconds: "power.idleSeconds",
  onBattery: "power.onBattery",
  thermalState: "power.thermalState",
  speedLimitPercent: "power.speedLimitPercent",
  suspended: "power.suspended",
  lowPowerMode: "power.lowPowerMode",
  locked: "power.locked",
  updatedAt: "power.updatedAt",
  stale: "power.stale",
} as const;

/** A label key for an id the server sends, or null for one this build does not know. */
function knownKey<const Keys extends Readonly<Record<string, string>>>(
  keys: Keys,
  id: string,
): Keys[keyof Keys] | null {
  return Object.hasOwn(keys, id) ? (keys[id as keyof Keys] ?? null) : null;
}

export function ResourceTelemetryDiagnostics({
  telemetry,
  paused,
  refresh,
}: {
  readonly telemetry: ResourceTelemetrySnapshot | undefined;
  readonly paused: boolean;
  readonly refresh: () => Promise<void>;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  const formatters = useLocaleFormatters();
  const format = useMemo(() => diagnosticsFormat(t, formatters), [t, formatters]);
  const { bytes: formatBytes, duration: formatDuration, percent: formatPercent, rate } = format;
  const relativeTimeLabel = format.relative;
  const groupLabel = (name: string) => {
    const key = knownKey(GROUP_KEYS, name);
    return key ? t(key) : name;
  };
  const powerLabel = (name: string) => {
    const key = knownKey(POWER_KEYS, name);
    return key ? t(key) : name;
  };
  const target = useSettingsTarget();
  const environmentId = target?.environmentId;
  const [windowIndex, setWindowIndex] = useState(0);
  const [history, setHistory] = useState<ResourceTelemetryHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [showIdle, setShowIdle] = useState(true);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const historyRefresh = useRef<(() => Promise<void>) | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const retryCapability = useDiagnosticsCapability(WS_METHODS.serverRetryResourceTelemetry);
  const historyCapability = useDiagnosticsCapability(WS_METHODS.serverGetResourceTelemetryHistory);
  const selectedWindow = WINDOWS[windowIndex] ?? WINDOWS[0];
  const retryLifetime = useRef(0);
  useEffect(() => {
    retryLifetime.current += 1;
    setRetrying(false);
    return () => {
      retryLifetime.current += 1;
    };
  }, [environmentId]);
  useEffect(() => {
    setHistory(null);
    setError(null);
    if (!historyCapability.allowed) {
      setLoading(false);
      return;
    }
    const controller = createDiagnosticsRefresh({
      fetch: async () => {
        const server = environmentId
          ? readEnvironmentApi(environmentId)?.server
          : ensureLocalApi().server;
        if (!server?.getResourceTelemetryHistory) throw new Error(t("resource.historyUnavailable"));
        return server.getResourceTelemetryHistory({
          windowMs: selectedWindow.windowMs,
          bucketMs: selectedWindow.bucketMs,
        });
      },
      onSuccess: (value) => {
        setHistory(value);
        setError(null);
      },
      onError: (cause) => setError(errorMessage(cause, t("resource.historyFailed"))),
      onLoading: setLoading,
    });
    historyRefresh.current = controller.refresh;
    const poll = () => {
      if (!pausedRef.current && document.visibilityState === "visible") void controller.refresh();
    };
    poll();
    const interval = window.setInterval(poll, 5_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.dispose();
      historyRefresh.current = null;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [environmentId, selectedWindow, historyCapability.allowed, historyCapability.reason, t]);

  async function retry() {
    if (retrying || !retryCapability.allowed) return;
    const generation = retryLifetime.current;
    setRetrying(true);
    try {
      const server = environmentId
        ? readEnvironmentApi(environmentId)?.server
        : ensureLocalApi().server;
      if (!server?.retryResourceTelemetry) throw new Error(t("resource.retryUnavailable"));
      await server.retryResourceTelemetry();
      if (generation !== retryLifetime.current) return;
      await refresh();
      await historyRefresh.current?.();
    } catch (cause) {
      if (generation === retryLifetime.current)
        setError(errorMessage(cause, t("resource.retryFailed")));
    } finally {
      if (generation === retryLifetime.current) setRetrying(false);
    }
  }
  const health = telemetry?.health;
  const processes = visibleTelemetryProcesses(telemetry?.processes ?? [], collapsed).filter(
    (process) =>
      showIdle ||
      process.cpuPercent > 0 ||
      process.ioReadBytesPerSecond > 0 ||
      process.ioWriteBytesPerSecond > 0 ||
      process.category === "server",
  );
  const buckets = history?.buckets ?? [];
  const cpuMax = Math.max(1, ...buckets.map((bucket) => bucket.maxCpuPercent));
  const ioMax = Math.max(
    1,
    ...buckets.map((bucket) => Math.max(bucket.ioReadBytes, bucket.ioWriteBytes)),
  );
  const memoryMax = Math.max(1, ...buckets.map((bucket) => bucket.maxRssBytes));
  const speedLimit =
    telemetry?.speedLimitPercent == null
      ? t("common.unknown")
      : formatters.percent(telemetry.speedLimitPercent / 100);
  return (
    <>
      <SettingsSection
        title={t("resource.title")}
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={retrying || !retryCapability.allowed}
            onClick={() => void retry()}
          >
            {retrying ? t("resource.retrying") : t("resource.retry")}
          </Button>
        }
      >
        <p className="px-4 sm:px-5 py-3 text-xs text-muted-foreground">
          {telemetry
            ? t("resource.sampled", {
                time: relativeTimeLabel(telemetry.readAt),
                interval: formatDuration(telemetry.sampleIntervalMs),
              })
            : t("resource.waiting")}{" "}
          {t("resource.cpuNote")}
        </p>
        <dl className="grid grid-cols-2 gap-px border-t border-border/60 bg-border/60 lg:grid-cols-3">
          {(
            [
              [
                "resource.currentCpu",
                telemetry ? formatPercent(telemetry.groups.allRyco.currentCpuPercent) : null,
              ],
              [
                "resource.residentMemory",
                telemetry ? formatBytes(telemetry.groups.allRyco.currentRssBytes) : null,
              ],
              [
                "resource.processCount",
                telemetry ? formatters.number(telemetry.groups.allRyco.processCount) : null,
              ],
              [
                "resource.readThroughput",
                telemetry ? rate(telemetry.groups.allRyco.ioReadBytesPerSecond) : null,
              ],
              [
                "resource.writeThroughput",
                telemetry ? rate(telemetry.groups.allRyco.ioWriteBytesPerSecond) : null,
              ],
              ["resource.speedLimit", speedLimit],
            ] as const
          ).map(([key, shown]) => (
            <div key={key} className="bg-card px-4 py-4 sm:px-5">
              <dt className="text-xs text-muted-foreground">{t(key)}</dt>
              <dd className="mt-1.5 text-xl font-semibold tracking-tight tabular-nums">
                {shown ?? t("common.loading")}
              </dd>
            </div>
          ))}
        </dl>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[850px] text-left text-xs [&_td]:px-4 [&_td]:py-3">
            <thead className="border-y text-muted-foreground">
              <tr>
                {(
                  [
                    "resource.col.group",
                    "resource.col.processes",
                    "resource.col.cpuTime",
                    "resource.col.rssPeak",
                    "resource.col.rate",
                    "resource.col.total",
                    "resource.col.startsExits",
                  ] as const
                ).map((key) => (
                  <th className="px-4 sm:px-5 py-2 font-medium" key={key}>
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {telemetry
                ? Object.entries(telemetry.groups).map(([name, group]) => (
                    <tr key={name}>
                      <td>{groupLabel(name)}</td>
                      <td>{group.processCount}</td>
                      <td>
                        {formatPercent(group.currentCpuPercent)}
                        <div>{formatDuration(group.cpuTimeMs)}</div>
                      </td>
                      <td>
                        {formatBytes(group.currentRssBytes)}
                        <div>{formatBytes(group.peakRssBytes)}</div>
                      </td>
                      <td>
                        {rate(group.ioReadBytesPerSecond)}
                        <div>{rate(group.ioWriteBytesPerSecond)}</div>
                      </td>
                      <td>
                        {formatBytes(group.ioReadBytes)}
                        <div>{formatBytes(group.ioWriteBytes)}</div>
                      </td>
                      <td>
                        {group.processStarts} / {group.processExits}
                      </td>
                    </tr>
                  ))
                : null}
            </tbody>
          </table>
        </div>
      </SettingsSection>
      <SettingsSection title={t("host.title")}>
        {health ? (
          <div className="grid gap-3 border-t px-4 sm:px-5 py-3 text-xs sm:grid-cols-2">
            {(["native", "desktop"] as const).map((source) => (
              <div key={source}>
                <strong className="capitalize">
                  {t(`host.source.${source}`)}: {health[source].status}
                </strong>
                <p className="mt-1 text-muted-foreground">
                  {health[source].lastSampleAt
                    ? t("host.lastSample", { time: relativeTimeLabel(health[source].lastSampleAt) })
                    : t("host.noSample")}
                </p>
                {health[source].lastError ? (
                  <p className="mt-1 text-warning">{health[source].lastError}</p>
                ) : null}
              </div>
            ))}
            <p>
              {t("host.monitor", {
                version: health.sidecarVersion ?? t("host.versionUnavailable"),
                pid: health.sidecarPid ?? t("host.unavailable"),
                count: health.restartCount,
              })}
            </p>
            <p>
              {t("host.collection", {
                duration: format.fixed(health.collectionDurationMicros / 1_000, 2),
                scanned: health.scannedProcessCount,
                retained: health.retainedProcessCount,
                inaccessible: health.inaccessibleProcessCount,
              })}
            </p>
          </div>
        ) : null}
        <div className="border-t px-4 sm:px-5 py-3 text-xs">
          <h3 className="text-xs font-medium">{t("power.title")}</h3>
          {telemetry?.power ? (
            <dl className="mt-3 grid grid-cols-2 gap-3">
              {Object.entries(telemetry.power).map(([key, value]) => (
                <div key={key}>
                  <dt className="text-muted-foreground">{powerLabel(key)}</dt>
                  <dd>
                    {value === null
                      ? t("common.unknown")
                      : typeof value === "boolean"
                        ? value
                          ? t("common.yes")
                          : t("common.no")
                        : String(value)}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="mt-2 text-muted-foreground">{t("power.unavailable")}</p>
          )}
          <p className="mt-2">{t("power.speedLimit", { value: speedLimit })}</p>
        </div>
      </SettingsSection>
      <SettingsSection
        title={t("timeline.title")}
        headerAction={
          <div className="flex items-center gap-1">
            <div role="group" aria-label={t("timeline.periodLabel")} className="flex gap-1">
              {WINDOWS.map((window, index) => (
                <Button
                  key={window.id}
                  size="xs"
                  variant={windowIndex === index ? "secondary" : "outline"}
                  aria-pressed={windowIndex === index}
                  onClick={() => setWindowIndex(index)}
                >
                  {t(`window.${window.id}`)}
                </Button>
              ))}
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={loading}
              onClick={() => void historyRefresh.current?.()}
            >
              {t("common.refresh")}
            </Button>
          </div>
        }
      >
        {error ? (
          <p role="alert" className="px-4 sm:px-5 py-3 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <p className="px-4 sm:px-5 py-3 text-xs text-muted-foreground">
          {history
            ? t("timeline.summary", {
                cpuTime:
                  history.totalCpuTimeMs === undefined
                    ? t("common.unavailable")
                    : formatDuration(history.totalCpuTimeMs),
                count: history.retainedSampleCount,
                interval: formatDuration(history.sampleIntervalMs),
                time: relativeTimeLabel(history.readAt),
              })
            : t("timeline.collecting")}
        </p>
        <div className="grid gap-4 px-4 sm:px-5 pb-4 sm:grid-cols-2">
          {(["cpu", "memory", "read", "write"] as const).map((metric) => (
            <div key={metric}>
              <p className="mb-2 text-xs font-medium">{t(`timeline.${metric}`)}</p>
              <svg
                viewBox="0 0 400 100"
                role="img"
                aria-label={t(`timeline.${metric}Label`)}
                className="h-24 w-full text-info"
              >
                {buckets.map((bucket, index) => {
                  const value =
                    metric === "cpu"
                      ? bucket.maxCpuPercent / cpuMax
                      : metric === "memory"
                        ? bucket.maxRssBytes / memoryMax
                        : (metric === "read" ? bucket.ioReadBytes : bucket.ioWriteBytes) / ioMax;
                  const avg = bucket.avgCpuPercent / cpuMax;
                  return (
                    <g key={bucket.startedAt}>
                      <title>
                        {t("timeline.bucket", {
                          time: formatters.date(bucket.startedAt, "timeWithSeconds"),
                          average: formatPercent(bucket.avgCpuPercent),
                          peak: formatPercent(bucket.maxCpuPercent),
                          rss: formatBytes(bucket.maxRssBytes),
                          read: formatBytes(bucket.ioReadBytes),
                          write: formatBytes(bucket.ioWriteBytes),
                          count: bucket.maxProcessCount,
                        })}
                      </title>
                      <rect
                        x={(index * 400) / Math.max(1, buckets.length)}
                        y={100 - value * 100}
                        width={Math.max(1, 400 / Math.max(1, buckets.length) - 2)}
                        height={value * 100}
                        fill="currentColor"
                        opacity={metric === "cpu" ? 0.3 : 1}
                      />
                      {metric === "cpu" ? (
                        <rect
                          x={(index * 400) / Math.max(1, buckets.length)}
                          y={100 - avg * 100}
                          width={Math.max(1, 400 / Math.max(1, buckets.length) - 2)}
                          height={avg * 100}
                          fill="currentColor"
                        />
                      ) : null}
                    </g>
                  );
                })}
              </svg>
              <p className="text-[11px] text-muted-foreground">
                {t("timeline.scale", {
                  value:
                    metric === "cpu"
                      ? formatPercent(cpuMax)
                      : formatBytes(metric === "memory" ? memoryMax : ioMax),
                })}
              </p>
            </div>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[850px] text-left text-xs [&_td]:px-4 [&_td]:py-3">
            <thead className="border-y text-muted-foreground">
              <tr>
                {(
                  [
                    "timeline.col.process",
                    "timeline.col.cpu",
                    "timeline.col.cpuTime",
                    "timeline.col.rss",
                    "timeline.col.io",
                    "timeline.col.samples",
                  ] as const
                ).map((key) => (
                  <th key={key} className="px-4 sm:px-5 py-2 font-medium">
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {history?.topProcesses.map((process) => (
                <tr key={`${process.identity.pid}:${process.identity.startTimeMs}`}>
                  <td>
                    <details>
                      <summary className="cursor-pointer">
                        {process.name} ({process.identity.pid})
                      </summary>
                      <p className="max-w-72 break-all font-mono">{process.command}</p>
                    </details>
                    <div className="text-muted-foreground">{process.category}</div>
                  </td>
                  <td>
                    {formatPercent(process.avgCpuPercent)} / {formatPercent(process.maxCpuPercent)}
                  </td>
                  <td>{formatDuration(process.cpuTimeMs)}</td>
                  <td>
                    {formatBytes(process.currentRssBytes)} / {formatBytes(process.peakRssBytes)}
                  </td>
                  <td>
                    {process.ioSemantics === "unavailable"
                      ? t("common.unavailable")
                      : `${formatBytes(process.ioReadBytes)} / ${formatBytes(process.ioWriteBytes)}`}
                  </td>
                  <td>
                    {process.sampleCount} · {relativeTimeLabel(process.lastSeenAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SettingsSection>
      <SettingsSection
        title={t("tree.title")}
        headerAction={
          <Button
            size="xs"
            variant="outline"
            aria-pressed={showIdle}
            onClick={() => setShowIdle((value) => !value)}
          >
            {showIdle ? t("tree.hideIdle") : t("tree.showIdle")}
          </Button>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-left text-xs [&_td]:px-4 [&_td]:py-3 [&_td]:align-top">
            <thead className="border-b text-muted-foreground">
              <tr>
                {(
                  [
                    "tree.col.process",
                    "tree.col.pid",
                    "tree.col.cpu",
                    "tree.col.rss",
                    "tree.col.io",
                    "tree.col.wakeups",
                  ] as const
                ).map((key) => (
                  <th key={key} className="px-4 sm:px-5 py-2 font-medium">
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {processes.map((process) => (
                <tr key={`${process.identity.pid}:${process.identity.startTimeMs}`}>
                  <td className="max-w-80">
                    <div style={{ paddingLeft: Math.min(process.depth, 8) * 10 }}>
                      {process.childPids.length > 0 ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={t(
                            collapsed.has(`${process.identity.pid}:${process.identity.startTimeMs}`)
                              ? "tree.expand"
                              : "tree.collapse",
                            { name: process.name },
                          )}
                          aria-expanded={
                            !collapsed.has(
                              `${process.identity.pid}:${process.identity.startTimeMs}`,
                            )
                          }
                          onClick={() =>
                            setCollapsed((current) => {
                              const next = new Set(current);
                              const key = `${process.identity.pid}:${process.identity.startTimeMs}`;
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            })
                          }
                        >
                          {collapsed.has(`${process.identity.pid}:${process.identity.startTimeMs}`)
                            ? "+"
                            : "−"}
                        </Button>
                      ) : null}
                      <details>
                        <summary className="cursor-pointer break-all">{process.name}</summary>
                        <p className="mt-2 break-all font-mono">{process.command}</p>
                        <p>
                          {t("tree.seen", {
                            first: relativeTimeLabel(process.firstSeenAt),
                            last: relativeTimeLabel(process.lastSeenAt),
                          })}
                        </p>
                      </details>
                    </div>
                    <div className="mt-1 text-muted-foreground">
                      {process.category} {process.electronType} {process.electronServiceName} ·{" "}
                      {process.status}
                    </div>
                  </td>
                  <td>
                    {process.identity.pid} / {process.ppid}
                  </td>
                  <td>
                    {formatPercent(process.cpuPercent)}
                    <div>{formatDuration(process.cpuTimeMs)}</div>
                  </td>
                  <td>
                    {formatBytes(process.residentBytes)}
                    <div>{formatBytes(process.peakResidentBytes)}</div>
                    <div>{formatBytes(process.virtualBytes)}</div>
                  </td>
                  <td>
                    {process.ioSemantics === "unavailable" ? (
                      t("common.unavailable")
                    ) : (
                      <>
                        {t("tree.readRate", { rate: rate(process.ioReadBytesPerSecond) })}
                        <div>
                          {t("tree.writeRate", { rate: rate(process.ioWriteBytesPerSecond) })}
                        </div>
                        <div>
                          {t("tree.total", {
                            read: formatBytes(process.ioReadBytes),
                            write: formatBytes(process.ioWriteBytes),
                          })}
                        </div>
                      </>
                    )}
                    <div className="text-muted-foreground">{process.ioSemantics}</div>
                  </td>
                  <td>
                    {process.idleWakeupsPerSecond == null
                      ? t("common.unavailable")
                      : format.perSecond(format.fixed(process.idleWakeupsPerSecond, 1))}
                    <div>{formatDuration(process.runTimeMs)}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {processes.length === 0 ? (
          <p className="px-4 sm:px-5 py-3 text-xs text-muted-foreground">{t("tree.none")}</p>
        ) : null}
      </SettingsSection>
      <SettingsSection title={t("io.title")}>
        <p className="px-4 sm:px-5 py-3 text-xs text-muted-foreground">{t("io.note")}</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[650px] text-left text-xs [&_td]:px-4 [&_td]:py-3">
            <thead className="border-y text-muted-foreground">
              <tr>
                {(
                  [
                    "io.col.operation",
                    "io.col.read",
                    "io.col.write",
                    "io.col.count",
                    "io.col.duration",
                  ] as const
                ).map((key) => (
                  <th key={key} className="px-4 sm:px-5 py-2 font-medium">
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {telemetry?.attribution.entries.map((entry) => (
                <tr key={`${entry.component}:${entry.operation}`}>
                  <td>
                    {entry.component} / {entry.operation}
                  </td>
                  <td>{formatBytes(entry.logicalReadBytes)}</td>
                  <td>{formatBytes(entry.logicalWriteBytes)}</td>
                  <td>{entry.count}</td>
                  <td>{formatDuration(entry.durationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!telemetry?.attribution.entries.length ? (
          <p className="px-4 sm:px-5 py-3 text-xs text-muted-foreground">{t("io.none")}</p>
        ) : null}
      </SettingsSection>
    </>
  );
}
