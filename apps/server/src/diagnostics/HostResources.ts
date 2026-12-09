/**
 * A cheap sample of the node's machine: memory, CPU and free disk, each with a pressure level
 * (`none` / `elevated` / `severe`) that has hysteresis, so a value hovering at a threshold does
 * not flap.
 *
 * Nothing samples on a timer: `server.getHostResources` takes a sample when a client asks (the
 * thread details' Machine load while it is open, the sidebar's warning while the app is in the
 * foreground), and a sample younger than {@link HOST_RESOURCES_MIN_SAMPLE_INTERVAL_MS} is
 * reused, so any number of clients cost at most one sample every 5 s. Hysteresis and an
 * episode's start carry over only between samples close together: after a longer unwatched gap
 * the levels start afresh, since nobody saw what happened in between.
 *
 * Memory: Linux and Windows report available memory through `os.freemem()` (Linux: MemAvailable).
 * macOS reports only free pages there, which leaves out the file cache it reclaims on demand and
 * reads low on any machine that has been up a while; there the kernel's `memorystatus_level` (the
 * share of memory available, as `memory_pressure` prints it) is read instead, with `os.freemem()`
 * as the fallback, which then cannot raise a memory warning on its own.
 *
 * CPU: the one-minute load average per CPU, which counts work waiting for a CPU (busy alone is not
 * pressure). Windows has no load average; there the busy share since the previous sample stands
 * in for it.
 *
 * Disk: `statfs` on each data directory (state and worktrees); the fullest volume counts.
 *
 * @module HostResources
 */
import { execFile } from "node:child_process";
import * as NodeOS from "node:os";

import type {
  DiagnosticsHostResources,
  HostPressureLevel,
  HostPressureReading,
} from "@ryco/contracts";
import { Context, Effect, Layer } from "effect";

import { ServerConfig } from "../config.ts";
import { readVolumeSpace, type VolumeSpace } from "../volumeSpace.ts";

export const HOST_RESOURCES_MIN_SAMPLE_INTERVAL_MS = 5_000;
/** A previous sample older than this carries no hysteresis, episode or CPU baseline. */
export const HOST_RESOURCES_CONTINUITY_MS = 2 * 60_000;

const GiB = 1024 ** 3;

/** A low-space threshold: the smaller of an absolute amount and a share of the total. */
export interface LowAvailabilityThreshold {
  readonly bytes: number;
  readonly fraction: number;
}

export interface LowAvailabilityPolicy {
  readonly elevated: LowAvailabilityThreshold;
  readonly severe: LowAvailabilityThreshold;
}

/** Low below min(20 GiB, 15%), critical below min(5 GiB, 5%). */
export const DISK_PRESSURE_POLICY: LowAvailabilityPolicy = {
  elevated: { bytes: 20 * GiB, fraction: 0.15 },
  severe: { bytes: 5 * GiB, fraction: 0.05 },
};

/** Low below min(4 GiB, 15%) available, critical below min(1 GiB, 5%). */
export const MEMORY_PRESSURE_POLICY: LowAvailabilityPolicy = {
  elevated: { bytes: 4 * GiB, fraction: 0.15 },
  severe: { bytes: 1 * GiB, fraction: 0.05 },
};

/** Leaving a level needs this much more headroom than entering it. */
export const LOW_AVAILABILITY_EXIT_FACTOR = 1.25;

/** A signal where higher is worse: a level is entered at `enter` and left below `exit`. */
export interface HighSignalBand {
  readonly enter: number;
  readonly exit: number;
}

export interface HighSignalPolicy {
  readonly elevated: HighSignalBand;
  readonly severe: HighSignalBand;
}

/** One-minute load average per CPU. */
export const CPU_LOAD_PRESSURE_POLICY: HighSignalPolicy = {
  elevated: { enter: 1.5, exit: 1.2 },
  severe: { enter: 3, exit: 2.5 },
};

/** Busy share of all CPUs (0-1), where there is no load average (Windows). */
export const CPU_UTILIZATION_PRESSURE_POLICY: HighSignalPolicy = {
  elevated: { enter: 0.9, exit: 0.8 },
  severe: { enter: 0.98, exit: 0.93 },
};

export function classifyHighSignal(
  previous: HostPressureLevel,
  signal: number,
  policy: HighSignalPolicy,
): HostPressureLevel {
  if (signal >= policy.severe.enter || (previous === "severe" && signal >= policy.severe.exit)) {
    return "severe";
  }
  if (signal >= policy.elevated.enter || (previous !== "none" && signal >= policy.elevated.exit)) {
    return "elevated";
  }
  return "none";
}

const lowThresholdBytes = (threshold: LowAvailabilityThreshold, totalBytes: number) =>
  Math.min(threshold.bytes, threshold.fraction * totalBytes);

export function classifyLowAvailability(
  previous: HostPressureLevel,
  availableBytes: number,
  totalBytes: number,
  policy: LowAvailabilityPolicy,
): HostPressureLevel {
  if (totalBytes <= 0) return "none";
  const severe = lowThresholdBytes(policy.severe, totalBytes);
  const elevated = lowThresholdBytes(policy.elevated, totalBytes);
  const exit = LOW_AVAILABILITY_EXIT_FACTOR;
  if (availableBytes < severe || (previous === "severe" && availableBytes < severe * exit)) {
    return "severe";
  }
  if (availableBytes < elevated || (previous !== "none" && availableBytes < elevated * exit)) {
    return "elevated";
  }
  return "none";
}

/** Carries an episode's start while the level stays above `none`. */
export function nextPressureReading(
  previous: HostPressureReading | undefined,
  level: HostPressureLevel,
  sampledAt: string,
): HostPressureReading {
  if (level === "none") return { level };
  const since =
    previous !== undefined && previous.level !== "none" ? (previous.since ?? sampledAt) : sampledAt;
  return { level, since };
}

/** Cumulative CPU time of all cores, in the same unit as `os.cpus()` times, and their count. */
export interface CpuTimes {
  readonly idle: number;
  readonly total: number;
  readonly count: number;
}

export interface HostMemory {
  readonly totalMemoryBytes: number;
  readonly availableMemoryBytes: number;
  /** Whether `availableMemoryBytes` includes reclaimable cache (false: macOS free pages only). */
  readonly reliable: boolean;
}

export interface HostResourceReaders {
  readonly readMemory: () => Promise<HostMemory>;
  readonly readCpuTimes: () => CpuTimes;
  /** The one-minute load average, or null where the platform has none. */
  readonly loadAverage: () => number | null;
  readonly readVolume: (directory: string) => Promise<VolumeSpace>;
  readonly now: () => number;
}

const readMacMemoryStatusLevel = (): Promise<number | null> =>
  new Promise((resolve) => {
    execFile(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_level"],
      { timeout: 2_000, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve(null);
        const level = Number.parseInt(String(stdout).trim(), 10);
        resolve(Number.isFinite(level) && level >= 0 && level <= 100 ? level : null);
      },
    );
  });

/** Total and available memory, with macOS's available memory read from the kernel. */
export async function readHostMemory(): Promise<HostMemory> {
  const totalMemoryBytes = NodeOS.totalmem();
  if (process.platform === "darwin") {
    const level = await readMacMemoryStatusLevel();
    if (level !== null) {
      return {
        totalMemoryBytes,
        availableMemoryBytes: Math.round((totalMemoryBytes * level) / 100),
        reliable: true,
      };
    }
    return { totalMemoryBytes, availableMemoryBytes: NodeOS.freemem(), reliable: false };
  }
  return { totalMemoryBytes, availableMemoryBytes: NodeOS.freemem(), reliable: true };
}

function readCpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  const cpus = NodeOS.cpus();
  for (const cpu of cpus) {
    const { user, nice, sys, idle: cpuIdle, irq } = cpu.times;
    idle += cpuIdle;
    total += user + nice + sys + cpuIdle + irq;
  }
  return { idle, total, count: cpus.length };
}

export const nodeHostResourceReaders: HostResourceReaders = {
  readMemory: readHostMemory,
  readCpuTimes,
  loadAverage: () => (process.platform === "win32" ? null : (NodeOS.loadavg()[0] ?? null)),
  readVolume: readVolumeSpace,
  now: Date.now,
};

interface SamplerState {
  readonly sampledAtMs: number;
  readonly cpuTimes: CpuTimes;
  readonly result: DiagnosticsHostResources;
}

const finiteRound = (value: number, digits: number) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

export interface HostResourcesSampler {
  readonly sample: () => Promise<DiagnosticsHostResources>;
}

export function makeHostResourcesSampler(options: {
  /** Directories whose volumes hold the node's data; the fullest one counts. */
  readonly directories: ReadonlyArray<string>;
  readonly readers?: HostResourceReaders;
}): HostResourcesSampler {
  const readers = options.readers ?? nodeHostResourceReaders;
  const directories = [...new Set(options.directories)];
  let state: SamplerState | null = null;
  let inFlight: Promise<DiagnosticsHostResources> | null = null;

  const readFullestVolume = async (): Promise<VolumeSpace | null> => {
    const volumes = await Promise.all(
      directories.map((directory) => readers.readVolume(directory).catch(() => null)),
    );
    let fullest: VolumeSpace | null = null;
    for (const volume of volumes) {
      if (volume === null || volume.totalBytes <= 0) continue;
      if (
        fullest === null ||
        volume.freeBytes / volume.totalBytes < fullest.freeBytes / fullest.totalBytes
      ) {
        fullest = volume;
      }
    }
    return fullest;
  };

  const takeSample = async (): Promise<DiagnosticsHostResources> => {
    const [memory, volume] = await Promise.all([
      readers.readMemory().catch(() => null),
      readFullestVolume(),
    ]);
    const nowMs = readers.now();
    const sampledAt = new Date(nowMs).toISOString();
    const cpuTimes = readers.readCpuTimes();
    const cpuCount = Math.max(1, cpuTimes.count);
    const previous =
      state !== null && nowMs - state.sampledAtMs <= HOST_RESOURCES_CONTINUITY_MS ? state : null;
    const previousPressure = previous?.result.pressure;

    const idleDelta = previous ? cpuTimes.idle - previous.cpuTimes.idle : 0;
    const totalDelta = previous ? cpuTimes.total - previous.cpuTimes.total : 0;
    const utilization =
      previous && totalDelta > 0 ? Math.min(1, Math.max(0, 1 - idleDelta / totalDelta)) : null;
    const loadAverage = readers.loadAverage();
    const loadAveragePerCpu =
      loadAverage !== null && Number.isFinite(loadAverage) ? loadAverage / cpuCount : null;

    const previousLevel = (kind: "memory" | "cpu" | "disk"): HostPressureLevel =>
      previousPressure?.[kind].level ?? "none";
    const memoryLevel =
      memory === null || !memory.reliable
        ? "none"
        : classifyLowAvailability(
            previousLevel("memory"),
            memory.availableMemoryBytes,
            memory.totalMemoryBytes,
            MEMORY_PRESSURE_POLICY,
          );
    const cpuLevel =
      loadAveragePerCpu !== null
        ? classifyHighSignal(previousLevel("cpu"), loadAveragePerCpu, CPU_LOAD_PRESSURE_POLICY)
        : utilization !== null
          ? classifyHighSignal(previousLevel("cpu"), utilization, CPU_UTILIZATION_PRESSURE_POLICY)
          : previousLevel("cpu");
    const diskLevel =
      volume === null
        ? "none"
        : classifyLowAvailability(
            previousLevel("disk"),
            volume.freeBytes,
            volume.totalBytes,
            DISK_PRESSURE_POLICY,
          );

    const result: DiagnosticsHostResources = {
      cpuCount,
      totalMemoryBytes: Math.max(0, Math.round(memory?.totalMemoryBytes ?? 0)),
      availableMemoryBytes: Math.max(0, Math.round(memory?.availableMemoryBytes ?? 0)),
      sampledAt,
      ...(utilization !== null ? { cpuUtilizationPercent: finiteRound(utilization * 100, 1) } : {}),
      ...(loadAveragePerCpu !== null
        ? { loadAveragePerCpu: finiteRound(loadAveragePerCpu, 3) }
        : {}),
      ...(volume !== null
        ? {
            diskFreeBytes: Math.max(0, Math.round(volume.freeBytes)),
            diskTotalBytes: Math.max(0, Math.round(volume.totalBytes)),
          }
        : {}),
      pressure: {
        memory: nextPressureReading(previousPressure?.memory, memoryLevel, sampledAt),
        cpu: nextPressureReading(previousPressure?.cpu, cpuLevel, sampledAt),
        disk: nextPressureReading(previousPressure?.disk, diskLevel, sampledAt),
      },
    };
    state = { sampledAtMs: nowMs, cpuTimes, result };
    return result;
  };

  return {
    sample: () => {
      if (
        state !== null &&
        readers.now() - state.sampledAtMs < HOST_RESOURCES_MIN_SAMPLE_INTERVAL_MS
      ) {
        return Promise.resolve(state.result);
      }
      if (inFlight !== null) return inFlight;
      const pending = takeSample().finally(() => {
        inFlight = null;
      });
      inFlight = pending;
      return pending;
    },
  };
}

export interface HostResourcesShape {
  readonly sample: Effect.Effect<DiagnosticsHostResources>;
}

export class HostResources extends Context.Service<HostResources, HostResourcesShape>()(
  "ryco/diagnostics/HostResources",
) {}

export const makeHostResources = (directories: ReadonlyArray<string>): HostResourcesShape => {
  const sampler = makeHostResourcesSampler({ directories });
  return { sample: Effect.promise(() => sampler.sample()) };
};

/** One sampler for the whole server, so every client shares its samples and hysteresis. */
export const HostResourcesLive = Layer.effect(
  HostResources,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    return HostResources.of(makeHostResources([config.stateDir, config.worktreesDir]));
  }),
);
