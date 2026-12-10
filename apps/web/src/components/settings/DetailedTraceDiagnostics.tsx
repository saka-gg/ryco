import { settingsDiagnosticsMessages } from "@ryco/client-runtime/i18n/messages/settingsDiagnostics";
import type { DiagnosticsSnapshot } from "@ryco/contracts";
import { type ReactNode, useMemo } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { Button } from "../ui/button";
import { SettingsSection } from "./settingsLayout";
import { diagnosticsFormat } from "./DiagnosticsSettings.logic";

export function DiagnosticsTraceId({ value }: { readonly value: string }) {
  const t = useTranslation(settingsDiagnosticsMessages);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <code className="break-all text-[11px]">{value}</code>
      <Button
        size="xs"
        variant="ghost"
        aria-label={t("trace.copyId")}
        onClick={() => copyToClipboard(value, undefined)}
      >
        {isCopied ? t("common.copied") : t("common.copy")}
      </Button>
    </div>
  );
}

function FullText({ children }: { readonly children: string }) {
  return children.length > 180 ? (
    <details>
      <summary className="cursor-pointer break-words">{children.slice(0, 180)}…</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-sans">
        {children}
      </pre>
    </details>
  ) : (
    <span className="break-words">{children}</span>
  );
}

function Table({
  headers,
  children,
  empty,
}: {
  readonly headers: ReadonlyArray<string>;
  readonly children: ReactNode;
  readonly empty: boolean;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  if (empty)
    return (
      <p className="px-4 sm:px-5 py-4 text-sm text-muted-foreground">{t("trace.noRecords")}</p>
    );
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[680px] text-left text-xs [&_td]:px-4 [&_td]:py-3 [&_td]:align-top">
        <thead className="border-b text-muted-foreground">
          <tr>
            {headers.map((header) => (
              <th key={header} className="px-4 sm:px-5 py-2 font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">{children}</tbody>
      </table>
    </div>
  );
}

export function DetailedTraceDiagnostics({
  snapshot,
  nowMs,
}: {
  readonly snapshot: DiagnosticsSnapshot | null;
  readonly nowMs: number;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  const formatters = useLocaleFormatters();
  const { duration, relative } = useMemo(() => diagnosticsFormat(t, formatters), [t, formatters]);
  const summary = snapshot?.tracing.summary;
  const names = snapshot?.tracing.topSpanNames ?? [];
  const failures = snapshot?.failures.common ?? [];
  const logs = summary?.latestWarningAndErrorLogs ?? [];
  return (
    <>
      <SettingsSection title={t("trace.title")}>
        <dl className="grid grid-cols-2 gap-4 px-4 sm:px-5 py-4 text-xs lg:grid-cols-4">
          {(
            [
              ["trace.retainedSpans", snapshot?.tracing.retainedSpanCount],
              ["trace.failures", summary?.failureCount],
              ["trace.interrupted", summary?.interruptionCount],
              ["trace.slowSpans", summary?.slowSpanCount],
              ["trace.parseErrors", summary?.parseErrorCount],
              ["trace.slowThreshold", summary ? duration(summary.slowSpanThresholdMs) : undefined],
              [
                "trace.firstSpan",
                summary?.firstSpanAt ? relative(summary.firstSpanAt, nowMs) : undefined,
              ],
              [
                "trace.lastSpan",
                summary?.lastSpanAt ? relative(summary.lastSpanAt, nowMs) : undefined,
              ],
            ] as const
          ).map(([key, value]) => (
            <div key={key}>
              <dt className="text-muted-foreground">{t(key)}</dt>
              <dd className="mt-1 font-mono">{value ?? t("common.unavailable")}</dd>
            </div>
          ))}
        </dl>
        {summary?.partialFailure ? (
          <p className="px-4 sm:px-5 pb-3 text-xs text-warning">{t("trace.partial")}</p>
        ) : null}
        {summary ? (
          <details className="border-t px-4 sm:px-5 py-3 text-xs">
            <summary className="cursor-pointer">{t("trace.collection")}</summary>
            <div className="mt-2 space-y-2">
              <p>
                {t("trace.logLevels", {
                  levels:
                    Object.entries(summary.logLevelCounts)
                      .map(([level, count]) => `${level}: ${count}`)
                      .join(" · ") || t("common.none"),
                })}
              </p>
              {summary.scannedFilePaths.map((path) => (
                <p key={path} className="break-all font-mono">
                  {path}
                </p>
              ))}
            </div>
          </details>
        ) : null}
      </SettingsSection>
      <SettingsSection title={t("trace.commonFailures")}>
        <Table
          headers={[
            t("trace.col.sourceCategory"),
            t("trace.col.count"),
            t("trace.col.cause"),
            t("trace.col.lastSeen"),
          ]}
          empty={failures.length === 0}
        >
          {failures.map((failure) => (
            <tr key={`${failure.source}:${failure.signature}`}>
              <td>
                {failure.source}
                <div className="text-muted-foreground">{failure.category}</div>
              </td>
              <td className="font-mono">{failure.count}</td>
              <td className="max-w-96">
                <FullText>{failure.sampleMessage}</FullText>
              </td>
              <td className="whitespace-nowrap">{relative(failure.latestAt, nowMs)}</td>
            </tr>
          ))}
        </Table>
      </SettingsSection>
      <SettingsSection title={t("trace.spanLogs")}>
        <Table
          headers={[
            t("trace.col.time"),
            t("trace.col.level"),
            t("trace.col.span"),
            t("trace.col.message"),
            t("trace.col.trace"),
          ]}
          empty={logs.length === 0}
        >
          {logs.map((log) => (
            <tr key={`${log.traceId}:${log.spanId}:${log.seenAt}:${log.level}:${log.message}`}>
              <td className="whitespace-nowrap">{relative(log.seenAt, nowMs)}</td>
              <td>{log.level}</td>
              <td>{log.spanName}</td>
              <td className="max-w-96">
                <FullText>{log.message}</FullText>
              </td>
              <td>
                <DiagnosticsTraceId value={log.traceId} />
              </td>
            </tr>
          ))}
        </Table>
      </SettingsSection>
      <SettingsSection title={t("tracing.topSpans")}>
        <Table
          headers={[
            t("trace.col.span"),
            t("trace.col.count"),
            t("trace.col.failures"),
            t("trace.col.average"),
            t("trace.col.maximum"),
            t("trace.col.total"),
          ]}
          empty={names.length === 0}
        >
          {names.map((span) => (
            <tr key={span.name}>
              <td>{span.name}</td>
              <td>{span.count}</td>
              <td>{span.failureCount}</td>
              <td>{duration(span.averageDurationMs)}</td>
              <td>{duration(span.maxDurationMs)}</td>
              <td>{duration(span.totalDurationMs)}</td>
            </tr>
          ))}
        </Table>
      </SettingsSection>
      <SettingsSection title={t("trace.recentSpans")}>
        <Table
          headers={[
            t("trace.col.span"),
            t("trace.col.status"),
            t("trace.col.duration"),
            t("trace.col.ended"),
            t("trace.col.trace"),
          ]}
          empty={!snapshot?.tracing.recentSpans.length}
        >
          {snapshot?.tracing.recentSpans.map((span) => (
            <tr key={span.id}>
              <td>
                {span.name}
                {span.failureMessage ? (
                  <div className="mt-1 text-destructive">
                    <FullText>{span.failureMessage}</FullText>
                  </div>
                ) : null}
              </td>
              <td>{span.status}</td>
              <td>{duration(span.durationMs)}</td>
              <td className="whitespace-nowrap">{relative(span.endTime, nowMs)}</td>
              <td>
                <DiagnosticsTraceId value={span.traceId} />
              </td>
            </tr>
          ))}
        </Table>
      </SettingsSection>
    </>
  );
}
