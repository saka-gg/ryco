/**
 * Which machine warnings (low memory, low disk) a client shows for a node's host sample, and the
 * device's dismissals of them.
 *
 * A warning can be hidden "until it clears" or for an hour. "Until it clears" names the episode
 * it hides (the `since` the node reports for the level), so the problem clearing and coming back,
 * or a stretch no client watched, shows the warning again. Older nodes report no episode; there
 * only the hour is offered. Dismissals are kept per device by the caller (localStorage on web).
 *
 * @module hostPressure
 */
import type { DiagnosticsHostResources, EnvironmentId, HostPressureLevel } from "@ryco/contracts";
import { formatBytes } from "@ryco/shared/byteSize";
import * as Schema from "effect/Schema";

export const HOST_PRESSURE_WARNING_KINDS = ["memory", "disk"] as const;
export type HostPressureWarningKind = (typeof HOST_PRESSURE_WARNING_KINDS)[number];

export interface HostPressureWarning {
  readonly kind: HostPressureWarningKind;
  readonly level: Exclude<HostPressureLevel, "none">;
  /** When the episode began; absent from older nodes. */
  readonly since: string | undefined;
}

/** How long "Hide for 1 hour" hides a warning. */
export const HOST_PRESSURE_HIDE_FOR_MS = 60 * 60_000;
/** Entries kept at most; the oldest go first. */
export const HOST_PRESSURE_DISMISSALS_LIMIT = 32;

export type HostPressureDismissMode = "until-clear" | "hour";

export const HostPressureDismissal = Schema.Struct({
  environmentId: Schema.String,
  kind: Schema.Literals(HOST_PRESSURE_WARNING_KINDS),
  /** "Until it clears": the episode it hides. */
  episode: Schema.optional(Schema.String),
  /** A timed hide: when it ends, in epoch milliseconds. */
  until: Schema.optional(Schema.Number),
});
export type HostPressureDismissal = typeof HostPressureDismissal.Type;

export const HostPressureDismissals = Schema.Struct({
  entries: Schema.Array(HostPressureDismissal),
});
export type HostPressureDismissals = typeof HostPressureDismissals.Type;

export const EMPTY_HOST_PRESSURE_DISMISSALS: HostPressureDismissals = Object.freeze({
  entries: Object.freeze([]) as ReadonlyArray<HostPressureDismissal>,
});

const LEVEL_RANK: Readonly<Record<HostPressureLevel, number>> = {
  none: 0,
  elevated: 1,
  severe: 2,
};

export function hostPressureLevelRank(level: HostPressureLevel): number {
  return LEVEL_RANK[level];
}

/** The warnings a host sample raises, worst first. */
export function hostPressureWarnings(
  resources: DiagnosticsHostResources | null | undefined,
): ReadonlyArray<HostPressureWarning> {
  const pressure = resources?.pressure;
  if (!pressure) return [];
  const warnings: HostPressureWarning[] = [];
  for (const kind of HOST_PRESSURE_WARNING_KINDS) {
    const reading = pressure[kind];
    if (reading.level === "none") continue;
    warnings.push({ kind, level: reading.level, since: reading.since });
  }
  return warnings.toSorted((left, right) => LEVEL_RANK[right.level] - LEVEL_RANK[left.level]);
}

export function canHideUntilClear(warning: HostPressureWarning): boolean {
  return warning.since !== undefined;
}

const matches = (
  entry: HostPressureDismissal,
  environmentId: EnvironmentId | string,
  kind: HostPressureWarningKind,
) => entry.environmentId === environmentId && entry.kind === kind;

export function isHostPressureWarningDismissed(
  dismissals: HostPressureDismissals,
  environmentId: EnvironmentId | string,
  warning: HostPressureWarning,
  now: number,
): boolean {
  const entry = dismissals.entries.find((candidate) =>
    matches(candidate, environmentId, warning.kind),
  );
  if (!entry) return false;
  if (entry.episode !== undefined) {
    return warning.since !== undefined && entry.episode === warning.since;
  }
  return entry.until !== undefined && now < entry.until;
}

/** The warnings of a sample the device has not hidden, worst first. */
export function visibleHostPressureWarnings(
  resources: DiagnosticsHostResources | null | undefined,
  environmentId: EnvironmentId | string,
  dismissals: HostPressureDismissals,
  now: number,
): ReadonlyArray<HostPressureWarning> {
  return hostPressureWarnings(resources).filter(
    (warning) => !isHostPressureWarningDismissed(dismissals, environmentId, warning, now),
  );
}

/**
 * Hides a warning. "Until it clears" without an episode (an older node) hides it for an hour,
 * the only hide such a node can end.
 */
export function dismissHostPressureWarning(
  dismissals: HostPressureDismissals,
  environmentId: EnvironmentId | string,
  warning: HostPressureWarning,
  mode: HostPressureDismissMode,
  now: number,
): HostPressureDismissals {
  const entry: HostPressureDismissal =
    mode === "until-clear" && warning.since !== undefined
      ? { environmentId, kind: warning.kind, episode: warning.since }
      : { environmentId, kind: warning.kind, until: now + HOST_PRESSURE_HIDE_FOR_MS };
  const others = dismissals.entries.filter(
    (candidate) => !matches(candidate, environmentId, warning.kind),
  );
  return { entries: [...others, entry].slice(-HOST_PRESSURE_DISMISSALS_LIMIT) };
}

/**
 * Drops dismissals that can no longer hide anything: ended timed hides, and, for an environment
 * whose current sample is known, hides of an episode that has cleared or been replaced. Returns
 * the same object when nothing changed, so a caller can skip writing it.
 */
export function pruneHostPressureDismissals(
  dismissals: HostPressureDismissals,
  now: number,
  current?: {
    readonly environmentId: EnvironmentId | string;
    readonly resources: DiagnosticsHostResources;
  },
): HostPressureDismissals {
  const currentWarnings = current ? hostPressureWarnings(current.resources) : [];
  const entries = dismissals.entries.filter((entry) => {
    if (entry.until !== undefined) return now < entry.until;
    if (entry.episode === undefined) return false;
    if (!current || current.resources.pressure === undefined) return true;
    if (entry.environmentId !== current.environmentId) return true;
    return currentWarnings.some(
      (warning) => warning.kind === entry.kind && warning.since === entry.episode,
    );
  });
  return entries.length === dismissals.entries.length ? dismissals : { entries };
}

export type HostResourceMeterKey = "cpu" | "gpu" | "memory" | "disk";

/** One figure of a machine-load view. */
export interface HostResourceMeter {
  readonly key: HostResourceMeterKey;
  readonly label: string;
  /** The figure on its own, such as "42% CPU", "10/64 GB" or "93 GB free". */
  readonly headline: string;
  readonly detail: string;
  readonly level: HostPressureLevel;
}

const clampPercent = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

/** "10/64 GB", or "900 MB/64 GB" where the two are counted in different units. */
function formatShareOf(used: number, total: number): string {
  const [usedText, totalText] = [formatBytes(used), formatBytes(total)];
  const unit = totalText.slice(totalText.lastIndexOf(" "));
  return `${usedText.endsWith(unit) ? usedText.slice(0, -unit.length) : usedText}/${totalText}`;
}

/**
 * CPU, GPU, memory and disk figures of a host sample. CPU is the busy share when the node measured
 * one (from its second sample on), else the load per CPU; a figure the sample does not hold is
 * left out.
 */
export function hostResourceMeters(
  resources: DiagnosticsHostResources,
): ReadonlyArray<HostResourceMeter> {
  const meters: HostResourceMeter[] = [];
  const pressure = resources.pressure;
  const busy = resources.cpuUtilizationPercent;
  const load = resources.loadAveragePerCpu;
  if (busy !== undefined || load !== undefined) {
    meters.push({
      key: "cpu",
      label: "CPU",
      headline: `${clampPercent(busy ?? (load ?? 0) * 100)}% CPU`,
      detail:
        load !== undefined
          ? `load ${(load * resources.cpuCount).toFixed(1)} on ${resources.cpuCount} cores`
          : `${resources.cpuCount} cores`,
      level: pressure?.cpu.level ?? "none",
    });
  }
  if (resources.gpuUtilizationPercent !== undefined) {
    const percent = clampPercent(resources.gpuUtilizationPercent);
    meters.push({
      key: "gpu",
      label: "GPU",
      headline: `${percent}% GPU`,
      detail: `${percent}% busy`,
      level: "none",
    });
  }
  if (resources.totalMemoryBytes > 0) {
    const used = Math.max(0, resources.totalMemoryBytes - resources.availableMemoryBytes);
    meters.push({
      key: "memory",
      label: "Memory",
      headline: formatShareOf(used, resources.totalMemoryBytes),
      detail: `${formatBytes(resources.availableMemoryBytes)} available`,
      level: pressure?.memory.level ?? "none",
    });
  }
  if (
    resources.diskFreeBytes !== undefined &&
    resources.diskTotalBytes !== undefined &&
    resources.diskTotalBytes > 0
  ) {
    meters.push({
      key: "disk",
      label: "Disk",
      headline: `${formatBytes(resources.diskFreeBytes)} free`,
      detail: `${formatBytes(resources.diskFreeBytes)} of ${formatBytes(resources.diskTotalBytes)} free`,
      level: pressure?.disk.level ?? "none",
    });
  }
  return meters;
}

/** A warning in words, for a notice that names the machine separately. */
export function describeHostPressureWarning(warning: HostPressureWarning): string {
  if (warning.kind === "memory") {
    return warning.level === "severe" ? "Almost out of memory" : "Memory is running low";
  }
  return warning.level === "severe" ? "Almost out of disk space" : "Disk space is running low";
}
