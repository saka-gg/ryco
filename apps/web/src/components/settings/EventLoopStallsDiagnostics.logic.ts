import type { DiagnosticsEventLoopHistory, DiagnosticsEventLoopStall } from "@ryco/contracts";

import type { DiagnosticsFormat } from "./DiagnosticsSettings.logic";

/** Records written while the server was this young are labelled "during startup". */
export const STARTUP_STALL_UPTIME_MS = 60_000;
export const EVENT_LOOP_STALL_ROW_LIMIT = 20;
const MEMORY_PRESSURE_MAJOR_FAULTS = 1_000;

export type EventLoopHistoryState = "unsupported" | "empty" | "stalls";

export interface EventLoopHistorySummary {
  readonly state: EventLoopHistoryState;
  readonly headline: string;
  readonly detail: string;
}

const isThreadpoolKind = (kind: string) => kind.startsWith("threadpool");

const formatThreshold = (format: DiagnosticsFormat, ms: number) =>
  ms > 0 && ms % 1_000 === 0 ? `${format.fixed(ms / 1_000, 0)} s` : format.duration(ms);

export function summarizeEventLoopHistory(
  format: DiagnosticsFormat,
  history: DiagnosticsEventLoopHistory | undefined,
  nowMs: number,
): EventLoopHistorySummary {
  const { t } = format;
  if (history === undefined) {
    return { state: "unsupported", headline: t("stalls.unsupported"), detail: "" };
  }
  const threshold = formatThreshold(format, history.thresholdMs);
  if (history.recent.length === 0) {
    return {
      state: "empty",
      headline: t("stalls.empty", { threshold }),
      detail: t("stalls.emptyDetail"),
    };
  }
  // Counted by the server over the whole history, summary records' counts included.
  const threadpoolLast24h = history.last24h.threadpoolStalls;
  const threadpoolDetail =
    threadpoolLast24h > 0 ? t("stalls.threadpoolSlow", { count: threadpoolLast24h }) : "";
  if (history.last24h.stalls > 0) {
    return {
      state: "stalls",
      headline: t("stalls.last24h", {
        count: history.last24h.stalls,
        duration: format.duration(history.last24h.longestMs),
      }),
      detail: threadpoolDetail,
    };
  }
  const latest = history.recent[0];
  return {
    state: "stalls",
    headline: t("stalls.noneLast24h", { threshold }),
    detail:
      threadpoolDetail ||
      (latest ? t("stalls.lastRecorded", { time: format.relative(latest.time, nowMs) }) : ""),
  };
}

const cpuMs = (record: DiagnosticsEventLoopStall) =>
  record.cpuUserMs === undefined && record.cpuSystemMs === undefined
    ? undefined
    : (record.cpuUserMs ?? 0) + (record.cpuSystemMs ?? 0);

/** A short reading of the evidence, or undefined when it does not point anywhere. */
export function stallHint(
  { t }: Pick<DiagnosticsFormat, "t">,
  record: DiagnosticsEventLoopStall,
): string | undefined {
  if (isThreadpoolKind(record.kind)) return t("stalls.hint.threadpool");
  if (record.kind !== "event-loop" || record.durationMs <= 0) return undefined;
  const cpu = cpuMs(record);
  if (cpu === undefined) return undefined;
  if ((record.majorPageFaults ?? 0) >= MEMORY_PRESSURE_MAJOR_FAULTS) {
    return t("stalls.hint.memory");
  }
  // Kernel time without many major faults: large synchronous reads or writes, many small
  // synchronous file-system calls, or minor faults from touching fresh memory.
  if ((record.cpuSystemMs ?? 0) >= 0.5 * record.durationMs) return t("stalls.hint.kernel");
  if (cpu >= 0.7 * record.durationMs) return t("stalls.hint.cpu");
  if (cpu < 0.3 * record.durationMs) return t("stalls.hint.waiting");
  return undefined;
}

export function stallKindLabel({ t }: Pick<DiagnosticsFormat, "t">, kind: string): string {
  switch (kind) {
    case "event-loop":
      return t("stalls.kind.eventLoop");
    case "threadpool":
      return t("stalls.kind.threadpool");
    case "threadpool-pending":
      return t("stalls.kind.threadpoolPending");
    default:
      return kind;
  }
}

export interface EventLoopStallRow {
  readonly key: string;
  readonly label: string;
  readonly relativeTime: string;
  readonly duration: string;
  /** Set when the record covers more than one stall. */
  readonly countLabel: string | undefined;
  readonly duringStartup: boolean;
  readonly evidence: string;
  readonly hint: string | undefined;
  readonly phases: ReadonlyArray<string>;
}

function stallEvidence(format: DiagnosticsFormat, record: DiagnosticsEventLoopStall): string {
  const { t } = format;
  const parts: Array<string> = [];
  const cpu = cpuMs(record);
  if (cpu !== undefined) parts.push(t("stalls.evidence.cpu", { duration: format.duration(cpu) }));
  if ((record.majorPageFaults ?? 0) > 0) {
    parts.push(t("stalls.evidence.majorFaults", { count: record.majorPageFaults ?? 0 }));
  }
  if ((record.involuntaryContextSwitches ?? 0) > 0) {
    parts.push(t("stalls.evidence.preemptions", { count: record.involuntaryContextSwitches ?? 0 }));
  }
  if (record.rssBytes !== undefined) {
    parts.push(t("stalls.evidence.rss", { size: format.bytes(record.rssBytes) }));
  }
  if (record.loadAverage1m !== undefined) {
    const load = format.fixed(record.loadAverage1m, 2);
    parts.push(
      record.cpuCount !== undefined
        ? t("stalls.evidence.loadOnCores", { load, count: record.cpuCount })
        : t("stalls.evidence.load", { load }),
    );
  }
  if ((record.suspendedMs ?? 0) > 0) {
    parts.push(t("stalls.evidence.asleep", { duration: format.duration(record.suspendedMs ?? 0) }));
  }
  if (record.busySource === "cpu") parts.push(t("stalls.evidence.cpuTime"));
  return parts.join(" · ");
}

export function stallRows(
  format: DiagnosticsFormat,
  history: DiagnosticsEventLoopHistory | undefined,
  nowMs: number,
  limit = EVENT_LOOP_STALL_ROW_LIMIT,
): ReadonlyArray<EventLoopStallRow> {
  if (history === undefined) return [];
  return history.recent.slice(0, limit).map((record, index) => ({
    key: `${record.time}:${record.kind}:${record.pid ?? ""}:${index}`,
    label: stallKindLabel(format, record.kind),
    relativeTime: format.relative(record.time, nowMs),
    duration: format.duration(record.durationMs),
    countLabel:
      record.count > 1
        ? format.t("stalls.count", {
            count: record.count,
            total: format.duration(record.totalMs),
          })
        : undefined,
    duringStartup: record.uptimeMs !== undefined && record.uptimeMs < STARTUP_STALL_UPTIME_MS,
    evidence: stallEvidence(format, record),
    hint: stallHint(format, record),
    phases: [...new Set(record.phases ?? [])],
  }));
}
