import { describe, expect, it } from "vite-plus/test";

import { localeFormatters } from "./format.ts";

const MARCH_14 = new Date(2026, 2, 14, 15, 45);

describe("localeFormatters", () => {
  it("formats dates and numbers in the system's region when it speaks the interface language", () => {
    const formatters = localeFormatters({ locale: "en", regionalLocale: "en-GB" });
    expect(formatters.date(MARCH_14, "date")).toBe("14 Mar 2026");
    expect(formatters.number(1234.5)).toBe("1,234.5");
  });

  it("never mixes English formats into another interface language", () => {
    const formatters = localeFormatters({ locale: "de", regionalLocale: "en-US" });
    expect(formatters.date(MARCH_14, "monthDay")).toBe("14. März");
    expect(formatters.number(1234.5)).toBe("1.234,5");
    expect(formatters.percent(1.1)).toBe("110\u00a0%");
  });

  it("keeps the system's clock in another language, unless the setting overrides it", () => {
    expect(localeFormatters({ locale: "en", regionalLocale: "it-IT" }).date(MARCH_14, "time")).toBe(
      "15:45",
    );
    expect(
      localeFormatters({ locale: "de", regionalLocale: "de-DE" }, "12-hour").date(MARCH_14, "time"),
    ).toMatch(/^3:45\s?PM$/u);
    expect(
      localeFormatters({ locale: "en", regionalLocale: "en-US" }, "24-hour").date(MARCH_14, "time"),
    ).toBe("15:45");
  });

  it("says how long ago or until, with under a minute as now", () => {
    const now = MARCH_14.getTime();
    const en = localeFormatters({ locale: "en", regionalLocale: "en-US" });
    expect(en.relativeTime(now - 30_000, now)).toBe("now");
    expect(en.relativeTime(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(en.relativeTime(now + 2 * 86_400_000, now, "long")).toBe("in 2 days");
    const de = localeFormatters({ locale: "de", regionalLocale: "de-DE" });
    expect(de.relativeTime(now - 3 * 60_000, now, "long")).toBe("vor 3 Minuten");
    expect(en.relativeTime("not a date", now)).toBe("");
  });

  it("joins lists and picks plural categories in the interface language", () => {
    const de = localeFormatters({ locale: "de", regionalLocale: "en-US" });
    expect(de.list(["A", "B", "C"])).toBe("A, B und C");
    expect(de.pluralCategory(1)).toBe("one");
    expect(de.pluralCategory(2)).toBe("other");
  });

  it("returns the same formatters for the same inputs", () => {
    const selection = { locale: "de", regionalLocale: "de-AT" } as const;
    expect(localeFormatters(selection)).toBe(localeFormatters({ ...selection }));
  });
});
