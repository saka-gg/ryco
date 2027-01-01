import type { DiagnosticsHostResources, HostPressureLevel } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  dismissHostPressureWarning,
  EMPTY_HOST_PRESSURE_DISMISSALS,
  HOST_PRESSURE_DISMISSALS_LIMIT,
  HOST_PRESSURE_HIDE_FOR_MS,
  hostPressureWarnings,
  hostResourceMeters,
  isHostPressureWarningDismissed,
  pruneHostPressureDismissals,
  visibleHostPressureWarnings,
} from "./hostPressure.ts";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const EPISODE = "2026-01-01T11:00:00.000Z";

function sample(input: {
  readonly memory?: HostPressureLevel;
  readonly disk?: HostPressureLevel;
  readonly cpu?: HostPressureLevel;
  readonly since?: string | null;
}): DiagnosticsHostResources {
  const reading = (level: HostPressureLevel = "none") =>
    level === "none" || input.since === null ? { level } : { level, since: input.since ?? EPISODE };
  return {
    cpuCount: 8,
    totalMemoryBytes: 16,
    availableMemoryBytes: 8,
    pressure: {
      memory: reading(input.memory),
      cpu: reading(input.cpu),
      disk: reading(input.disk),
    },
  };
}

describe("hostPressureWarnings", () => {
  it("lists memory and disk at elevated or severe, worst first, never CPU", () => {
    expect(
      hostPressureWarnings(sample({ memory: "elevated", disk: "severe", cpu: "severe" })),
    ).toEqual([
      { kind: "disk", level: "severe", since: EPISODE },
      { kind: "memory", level: "elevated", since: EPISODE },
    ]);
    expect(hostPressureWarnings(sample({}))).toEqual([]);
    expect(
      hostPressureWarnings({ cpuCount: 1, totalMemoryBytes: 1, availableMemoryBytes: 1 }),
    ).toEqual([]);
    expect(hostPressureWarnings(null)).toEqual([]);
  });
});

describe("dismissals", () => {
  const diskWarning = hostPressureWarnings(sample({ disk: "severe" }))[0]!;

  it("hides a warning until its episode clears", () => {
    const dismissals = dismissHostPressureWarning(
      EMPTY_HOST_PRESSURE_DISMISSALS,
      "env-a",
      diskWarning,
      "until-clear",
      NOW,
    );
    expect(isHostPressureWarningDismissed(dismissals, "env-a", diskWarning, NOW)).toBe(true);
    // Another machine, another problem, or a new episode shows again.
    expect(isHostPressureWarningDismissed(dismissals, "env-b", diskWarning, NOW)).toBe(false);
    expect(
      visibleHostPressureWarnings(
        sample({ disk: "severe", memory: "elevated" }),
        "env-a",
        dismissals,
        NOW,
      ).map((warning) => warning.kind),
    ).toEqual(["memory"]);
    expect(
      visibleHostPressureWarnings(
        sample({ disk: "elevated", since: "2026-01-01T11:59:00.000Z" }),
        "env-a",
        dismissals,
        NOW,
      ),
    ).toHaveLength(1);
    // The episode lasts across a level change.
    expect(
      visibleHostPressureWarnings(sample({ disk: "elevated" }), "env-a", dismissals, NOW),
    ).toEqual([]);
  });

  it("hides a warning for an hour", () => {
    const dismissals = dismissHostPressureWarning(
      EMPTY_HOST_PRESSURE_DISMISSALS,
      "env-a",
      diskWarning,
      "hour",
      NOW,
    );
    expect(isHostPressureWarningDismissed(dismissals, "env-a", diskWarning, NOW)).toBe(true);
    expect(
      isHostPressureWarningDismissed(
        dismissals,
        "env-a",
        diskWarning,
        NOW + HOST_PRESSURE_HIDE_FOR_MS,
      ),
    ).toBe(false);
  });

  it("hides for an hour where the node reports no episode", () => {
    const legacy = hostPressureWarnings(sample({ memory: "severe", since: null }))[0]!;
    const dismissals = dismissHostPressureWarning(
      EMPTY_HOST_PRESSURE_DISMISSALS,
      "env-a",
      legacy,
      "until-clear",
      NOW,
    );
    expect(dismissals.entries).toEqual([
      { environmentId: "env-a", kind: "memory", until: NOW + HOST_PRESSURE_HIDE_FOR_MS },
    ]);
  });

  it("replaces an earlier hide of the same warning and keeps a bounded list", () => {
    let dismissals = dismissHostPressureWarning(
      EMPTY_HOST_PRESSURE_DISMISSALS,
      "env-a",
      diskWarning,
      "hour",
      NOW,
    );
    dismissals = dismissHostPressureWarning(dismissals, "env-a", diskWarning, "until-clear", NOW);
    expect(dismissals.entries).toEqual([
      { environmentId: "env-a", kind: "disk", episode: EPISODE },
    ]);
    for (let index = 0; index < HOST_PRESSURE_DISMISSALS_LIMIT + 5; index += 1) {
      dismissals = dismissHostPressureWarning(dismissals, `env-${index}`, diskWarning, "hour", NOW);
    }
    expect(dismissals.entries).toHaveLength(HOST_PRESSURE_DISMISSALS_LIMIT);
  });

  it("prunes ended hides and cleared episodes of the sampled machine only", () => {
    let dismissals = dismissHostPressureWarning(
      EMPTY_HOST_PRESSURE_DISMISSALS,
      "env-a",
      diskWarning,
      "until-clear",
      NOW,
    );
    dismissals = dismissHostPressureWarning(dismissals, "env-b", diskWarning, "until-clear", NOW);
    dismissals = dismissHostPressureWarning(dismissals, "env-c", diskWarning, "hour", NOW);

    expect(pruneHostPressureDismissals(dismissals, NOW)).toBe(dismissals);
    expect(
      pruneHostPressureDismissals(dismissals, NOW, {
        environmentId: "env-a",
        resources: sample({ disk: "elevated" }),
      }),
    ).toBe(dismissals);

    const pruned = pruneHostPressureDismissals(dismissals, NOW + HOST_PRESSURE_HIDE_FOR_MS, {
      environmentId: "env-a",
      resources: sample({}),
    });
    expect(pruned.entries).toEqual([{ environmentId: "env-b", kind: "disk", episode: EPISODE }]);
  });
});

describe("hostResourceMeters", () => {
  const GiB = 1024 ** 3;

  it("says CPU, GPU, memory and disk in a figure each, with their pressure levels", () => {
    const resources: DiagnosticsHostResources = {
      cpuCount: 8,
      totalMemoryBytes: 16 * GiB,
      availableMemoryBytes: 4 * GiB,
      cpuUtilizationPercent: 42.4,
      gpuUtilizationPercent: 7,
      loadAveragePerCpu: 0.5,
      diskFreeBytes: 10 * GiB,
      diskTotalBytes: 100 * GiB,
      pressure: {
        memory: { level: "none" },
        cpu: { level: "none" },
        disk: { level: "elevated", since: EPISODE },
      },
    };
    expect(hostResourceMeters(resources)).toEqual([
      {
        key: "cpu",
        label: "CPU",
        headline: "42% CPU",
        detail: "load 4.0 on 8 cores",
        level: "none",
      },
      { key: "gpu", label: "GPU", headline: "7% GPU", detail: "7% busy", level: "none" },
      {
        key: "memory",
        label: "Memory",
        headline: "12/16 GB",
        detail: "4.0 GB available",
        level: "none",
      },
      {
        key: "disk",
        label: "Disk",
        headline: "10 GB free",
        detail: "10 GB of 100 GB free",
        level: "elevated",
      },
    ]);
    // Counted in different units, each says its own.
    expect(
      hostResourceMeters({ ...resources, availableMemoryBytes: 15.5 * GiB }).find(
        (meter) => meter.key === "memory",
      )?.headline,
    ).toBe("512 MB/16 GB");
  });

  it("leaves out what an older node or a first sample cannot fill", () => {
    expect(
      hostResourceMeters({
        cpuCount: 4,
        totalMemoryBytes: 8 * GiB,
        availableMemoryBytes: 2 * GiB,
      }).map((meter) => meter.key),
    ).toEqual(["memory"]);
  });
});
