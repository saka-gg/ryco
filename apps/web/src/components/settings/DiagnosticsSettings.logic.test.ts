import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { settingsDiagnosticsMessages } from "@ryco/client-runtime/i18n/messages/settingsDiagnostics";
import { describe, expect, it } from "vite-plus/test";

import {
  diagnosticsFormat,
  durationBucketSeries,
  isDiagnosticsSpanFailure,
  resourceCpuSeries,
  resourceMemorySeries,
} from "./DiagnosticsSettings.logic";

const { bytes, duration, percent, relative } = diagnosticsFormat(
  i18n.translator(i18n.getSnapshot(), settingsDiagnosticsMessages),
  localeFormatters({ locale: "en", regionalLocale: "en-US" }),
);

describe("DiagnosticsSettings logic", () => {
  it("only gives failure styling to actual span failures", () => {
    expect(isDiagnosticsSpanFailure("success")).toBe(false);
    expect(isDiagnosticsSpanFailure("interrupted")).toBe(false);
    expect(isDiagnosticsSpanFailure("unset")).toBe(false);
    expect(isDiagnosticsSpanFailure("failure")).toBe(true);
    expect(isDiagnosticsSpanFailure("error")).toBe(true);
  });

  it("formats byte, duration, percent, and relative time labels", () => {
    expect(bytes(0)).toBe("0 B");
    expect(bytes(1536)).toBe("1.5 KB");
    expect(bytes(1023)).toBe("1023 B");
    expect(duration(950)).toBe("950 ms");
    expect(duration(1_500)).toBe("1.5 s");
    expect(percent(12.345)).toBe("12.3%");
    expect(percent(225)).toBe("225.0%");
    expect(percent(Number.NaN)).toBe("n/a");
    expect(relative("2026-06-14T12:00:00.000Z", Date.parse("2026-06-14T12:00:30.000Z"))).toBe(
      "30s ago",
    );
  });

  it("derives chart series from resource and bucket snapshots", () => {
    const samples = [
      {
        sampledAt: "2026-06-14T12:00:00.000Z",
        uptimeMs: 1,
        memory: {
          rssBytes: 100,
          heapUsedBytes: 50,
          heapTotalBytes: 70,
          externalBytes: 0,
          arrayBuffersBytes: 0,
        },
        cpu: {
          userMicros: 1,
          systemMicros: 2,
          utilizationPercent: 3,
        },
      },
    ];

    expect(resourceMemorySeries(samples)).toEqual([
      { label: "2026-06-14T12:00:00.000Z", value: 100 },
    ]);
    expect(resourceCpuSeries(samples)).toEqual([{ label: "2026-06-14T12:00:00.000Z", value: 3 }]);
    expect(durationBucketSeries([{ label: "<10ms", minMs: 0, maxMs: 10, count: 2 }])).toEqual([
      { label: "<10ms", value: 2 },
    ]);
  });
});
