import type {
  DiagnosticsDurationBucket,
  DiagnosticsResourceSample,
  DiagnosticsSpanStatus,
  DiagnosticsSpanNameSummary,
} from "@ryco/contracts";
import type { Translator } from "@ryco/client-runtime/i18n";
import type { LocaleFormatters } from "@ryco/client-runtime/i18n/format";
import type { settingsDiagnosticsMessages } from "@ryco/client-runtime/i18n/messages/settingsDiagnostics";

export type DiagnosticsTranslator = Translator<typeof settingsDiagnosticsMessages.source>;

/** The page's figures in the reader's language: sizes, durations, percents and "5s ago". */
export interface DiagnosticsFormat {
  readonly t: DiagnosticsTranslator;
  readonly formatters: LocaleFormatters;
  /** A number with exactly `digits` decimals and no grouping, as the units beside it expect. */
  readonly fixed: (value: number, digits: number) => string;
  /** Binary units, one decimal below 10, as `@ryco/shared/byteSize` states them. */
  readonly bytes: (bytes: number) => string;
  readonly rate: (bytesPerSecond: number) => string;
  /** "12.5/s": a figure already formatted, per second. */
  readonly perSecond: (value: string) => string;
  readonly duration: (ms: number) => string;
  readonly percent: (value: number | undefined) => string;
  readonly relative: (iso: string, nowMs?: number) => string;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function diagnosticsFormat(
  t: DiagnosticsTranslator,
  formatters: LocaleFormatters,
): DiagnosticsFormat {
  const fixed = (value: number, digits: number) =>
    formatters.number(value, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      useGrouping: false,
    });
  const bytes = (count: number) => {
    if (!Number.isFinite(count) || count <= 0) return `${fixed(0, 0)} ${BYTE_UNITS[0]}`;
    let value = count;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    return `${fixed(value, value >= 10 || unitIndex === 0 ? 0 : 1)} ${BYTE_UNITS[unitIndex]}`;
  };
  const duration = (ms: number) => {
    if (!Number.isFinite(ms) || ms <= 0) return `${fixed(0, 0)} ms`;
    if (ms < 1_000) return `${fixed(ms, 0)} ms`;
    if (ms < 60_000) return `${fixed(ms / 1_000, ms < 10_000 ? 1 : 0)} s`;
    return `${fixed(ms / 60_000, 1)} min`;
  };
  const percent = (value: number | undefined) =>
    value === undefined || !Number.isFinite(value)
      ? t("common.notAvailable")
      : formatters.percent(Math.max(0, value) / 100, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        });
  const relative = (iso: string, nowMs = Date.now()) => {
    const timestamp = Date.parse(iso);
    if (!Number.isFinite(timestamp)) return iso;
    const elapsedMs = Math.max(0, nowMs - timestamp);
    if (elapsedMs < 1_000) return t("relative.justNow");
    if (elapsedMs < 60_000) return t("relative.seconds", { count: Math.floor(elapsedMs / 1_000) });
    if (elapsedMs < 3_600_000)
      return t("relative.minutes", { count: Math.floor(elapsedMs / 60_000) });
    if (elapsedMs < 86_400_000)
      return t("relative.hours", { count: Math.floor(elapsedMs / 3_600_000) });
    return t("relative.days", { count: Math.floor(elapsedMs / 86_400_000) });
  };
  return {
    t,
    formatters,
    fixed,
    bytes,
    rate: (bytesPerSecond) => `${bytes(bytesPerSecond)}/s`,
    perSecond: (value) => `${value}/s`,
    duration,
    percent,
    relative,
  };
}

export function isDiagnosticsSpanFailure(status: DiagnosticsSpanStatus): boolean {
  return status === "failure" || status === "error";
}

export function resourceMemorySeries(samples: ReadonlyArray<DiagnosticsResourceSample>) {
  return samples.map((sample) => ({
    label: sample.sampledAt,
    value: sample.memory.rssBytes,
  }));
}

export function resourceCpuSeries(samples: ReadonlyArray<DiagnosticsResourceSample>) {
  return samples.map((sample) => ({
    label: sample.sampledAt,
    value: sample.cpu.utilizationPercent ?? 0,
  }));
}

export function durationBucketSeries(buckets: ReadonlyArray<DiagnosticsDurationBucket>) {
  return buckets.map((bucket) => ({
    label: bucket.label,
    value: bucket.count,
  }));
}

export function topSpanSeries(spans: ReadonlyArray<DiagnosticsSpanNameSummary>) {
  return spans.slice(0, 8).map((span) => ({
    label: span.name,
    value: span.count,
  }));
}
