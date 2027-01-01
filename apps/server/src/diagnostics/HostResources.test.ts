import { describe, expect, it } from "vite-plus/test";

import {
  classifyHighSignal,
  classifyLowAvailability,
  CPU_LOAD_PRESSURE_POLICY,
  DISK_PRESSURE_POLICY,
  HOST_RESOURCES_CONTINUITY_MS,
  HOST_RESOURCES_MIN_SAMPLE_INTERVAL_MS,
  type HostResourceReaders,
  makeHostResourcesSampler,
  MEMORY_PRESSURE_POLICY,
  nextPressureReading,
} from "./HostResources.ts";

const GiB = 1024 ** 3;

describe("classifyLowAvailability", () => {
  const disk = (previous: "none" | "elevated" | "severe", freeGiB: number, totalGiB = 1000) =>
    classifyLowAvailability(previous, freeGiB * GiB, totalGiB * GiB, DISK_PRESSURE_POLICY);

  it("uses the smaller of the absolute and relative thresholds", () => {
    // 1 TB disk: min(20 GiB, 150 GiB) = 20 GiB low, min(5 GiB, 50 GiB) = 5 GiB critical.
    expect(disk("none", 21)).toBe("none");
    expect(disk("none", 19)).toBe("elevated");
    expect(disk("none", 4)).toBe("severe");
    // 64 GiB disk: min(20, 9.6) = 9.6 GiB low, min(5, 3.2) = 3.2 GiB critical.
    expect(disk("none", 10, 64)).toBe("none");
    expect(disk("none", 9, 64)).toBe("elevated");
    expect(disk("none", 3, 64)).toBe("severe");
  });

  it("needs more headroom to leave a level than to enter it", () => {
    expect(disk("elevated", 21)).toBe("elevated");
    expect(disk("elevated", 26)).toBe("none");
    expect(disk("severe", 5.5)).toBe("severe");
    expect(disk("severe", 7)).toBe("elevated");
    expect(disk("severe", 30)).toBe("none");
  });

  it("classifies memory by the share available", () => {
    const memory = (previous: "none" | "elevated" | "severe", availableGiB: number) =>
      classifyLowAvailability(previous, availableGiB * GiB, 16 * GiB, MEMORY_PRESSURE_POLICY);
    // 16 GiB: min(4, 2.4) = 2.4 GiB low, min(1, 0.8) = 0.8 GiB critical.
    expect(memory("none", 3)).toBe("none");
    expect(memory("none", 2)).toBe("elevated");
    expect(memory("none", 0.5)).toBe("severe");
    expect(memory("elevated", 2.8)).toBe("elevated");
  });

  it("reads an unknown total as no pressure", () => {
    expect(classifyLowAvailability("severe", 0, 0, DISK_PRESSURE_POLICY)).toBe("none");
  });
});

describe("classifyHighSignal", () => {
  it("enters and leaves the load bands with hysteresis", () => {
    expect(classifyHighSignal("none", 1.4, CPU_LOAD_PRESSURE_POLICY)).toBe("none");
    expect(classifyHighSignal("none", 1.5, CPU_LOAD_PRESSURE_POLICY)).toBe("elevated");
    expect(classifyHighSignal("elevated", 1.3, CPU_LOAD_PRESSURE_POLICY)).toBe("elevated");
    expect(classifyHighSignal("elevated", 1.1, CPU_LOAD_PRESSURE_POLICY)).toBe("none");
    expect(classifyHighSignal("none", 3.2, CPU_LOAD_PRESSURE_POLICY)).toBe("severe");
    expect(classifyHighSignal("severe", 2.6, CPU_LOAD_PRESSURE_POLICY)).toBe("severe");
    expect(classifyHighSignal("severe", 2.4, CPU_LOAD_PRESSURE_POLICY)).toBe("elevated");
  });
});

describe("nextPressureReading", () => {
  it("keeps an episode's start until the level clears", () => {
    const first = nextPressureReading(undefined, "elevated", "2026-01-01T00:00:00.000Z");
    expect(first).toEqual({ level: "elevated", since: "2026-01-01T00:00:00.000Z" });
    const worse = nextPressureReading(first, "severe", "2026-01-01T00:00:05.000Z");
    expect(worse.since).toBe("2026-01-01T00:00:00.000Z");
    const cleared = nextPressureReading(worse, "none", "2026-01-01T00:00:10.000Z");
    expect(cleared).toEqual({ level: "none" });
    expect(nextPressureReading(cleared, "elevated", "2026-01-01T00:00:15.000Z").since).toBe(
      "2026-01-01T00:00:15.000Z",
    );
  });
});

function fakeReaders(initial: {
  readonly freeDiskGiB: number;
  readonly availableMemoryGiB?: number;
  readonly memoryReliable?: boolean;
  readonly loadAverage?: number | null;
}) {
  const current = {
    nowMs: Date.parse("2026-01-01T00:00:00.000Z"),
    freeDiskGiB: initial.freeDiskGiB,
    availableMemoryGiB: initial.availableMemoryGiB ?? 8,
    memoryReliable: initial.memoryReliable ?? true,
    loadAverage: initial.loadAverage === undefined ? 1 : initial.loadAverage,
    gpuLoad: null as number | null,
    idle: 0,
    total: 0,
    volumeReads: 0,
  };
  const readers: HostResourceReaders = {
    readMemory: async () => ({
      totalMemoryBytes: 16 * GiB,
      availableMemoryBytes: current.availableMemoryGiB * GiB,
      reliable: current.memoryReliable,
    }),
    readCpuTimes: () => ({ idle: current.idle, total: current.total, count: 4 }),
    loadAverage: () => current.loadAverage,
    readGpuLoad: async () => current.gpuLoad,
    readVolume: async (directory) => {
      current.volumeReads += 1;
      if (directory === "/missing") throw new Error("ENOENT");
      if (directory === "/roomy") return { freeBytes: 900 * GiB, totalBytes: 1000 * GiB };
      return { freeBytes: current.freeDiskGiB * GiB, totalBytes: 1000 * GiB };
    },
    now: () => current.nowMs,
  };
  return { current, readers };
}

describe("makeHostResourcesSampler", () => {
  it("reports the fullest readable volume and skips unreadable ones", async () => {
    const { readers } = fakeReaders({ freeDiskGiB: 10 });
    const sampler = makeHostResourcesSampler({
      directories: ["/roomy", "/data", "/missing"],
      readers,
    });
    const sample = await sampler.sample();
    expect(sample.diskFreeBytes).toBe(10 * GiB);
    expect(sample.diskTotalBytes).toBe(1000 * GiB);
    expect(sample.pressure?.disk).toEqual({ level: "elevated", since: sample.sampledAt });
    expect(sample.loadAveragePerCpu).toBe(0.25);
    // No baseline yet for the busy share.
    expect(sample.cpuUtilizationPercent).toBeUndefined();
  });

  it("reuses a recent sample and coalesces concurrent requests", async () => {
    const { current, readers } = fakeReaders({ freeDiskGiB: 500 });
    const sampler = makeHostResourcesSampler({ directories: ["/data"], readers });
    const [first, second] = await Promise.all([sampler.sample(), sampler.sample()]);
    expect(second).toBe(first);
    expect(current.volumeReads).toBe(1);
    current.nowMs += HOST_RESOURCES_MIN_SAMPLE_INTERVAL_MS - 1;
    expect(await sampler.sample()).toBe(first);
    current.nowMs += 1;
    expect(await sampler.sample()).not.toBe(first);
    expect(current.volumeReads).toBe(2);
  });

  it("measures the busy share between samples", async () => {
    const { current, readers } = fakeReaders({ freeDiskGiB: 500, loadAverage: null });
    const sampler = makeHostResourcesSampler({ directories: ["/data"], readers });
    current.idle = 1_000;
    current.total = 2_000;
    await sampler.sample();
    current.nowMs += HOST_RESOURCES_MIN_SAMPLE_INTERVAL_MS;
    current.idle += 100;
    current.total += 1_000;
    const sample = await sampler.sample();
    expect(sample.cpuUtilizationPercent).toBe(90);
    expect(sample.loadAveragePerCpu).toBeUndefined();
    // Without a load average, the busy share decides (Windows).
    expect(sample.pressure?.cpu.level).toBe("elevated");
  });

  it("reports the GPU's share where there is one to read", async () => {
    const { current, readers } = fakeReaders({ freeDiskGiB: 500 });
    const sampler = makeHostResourcesSampler({ directories: ["/data"], readers });
    expect(await sampler.sample()).not.toHaveProperty("gpuUtilizationPercent");
    current.nowMs += HOST_RESOURCES_MIN_SAMPLE_INTERVAL_MS;
    current.gpuLoad = 51;
    expect((await sampler.sample()).gpuUtilizationPercent).toBe(51);
  });

  it("keeps hysteresis and the episode between close samples only", async () => {
    const { current, readers } = fakeReaders({ freeDiskGiB: 19 });
    const sampler = makeHostResourcesSampler({ directories: ["/data"], readers });
    const first = await sampler.sample();
    expect(first.pressure?.disk.level).toBe("elevated");

    current.nowMs += HOST_RESOURCES_MIN_SAMPLE_INTERVAL_MS;
    current.freeDiskGiB = 22;
    const held = await sampler.sample();
    expect(held.pressure?.disk).toEqual({ level: "elevated", since: first.sampledAt });

    // After an unwatched gap the same value starts afresh: below the exit, above the entry.
    current.nowMs += HOST_RESOURCES_CONTINUITY_MS + 1;
    const fresh = await sampler.sample();
    expect(fresh.pressure?.disk).toEqual({ level: "none" });
  });

  it("raises no memory warning from macOS free pages alone", async () => {
    const { readers } = fakeReaders({
      freeDiskGiB: 500,
      availableMemoryGiB: 0.2,
      memoryReliable: false,
    });
    const sample = await makeHostResourcesSampler({ directories: ["/data"], readers }).sample();
    expect(sample.availableMemoryBytes).toBe(Math.round(0.2 * GiB));
    expect(sample.pressure?.memory.level).toBe("none");
  });
});
