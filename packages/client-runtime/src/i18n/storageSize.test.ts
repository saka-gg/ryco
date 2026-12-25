import { describe, expect, it } from "vite-plus/test";

import { settingsDataMessages } from "./catalogs/en/settingsData.ts";
import { localeFormatters } from "./format.ts";
import { i18n } from "./index.ts";
import { resolveLocaleSelection } from "./locales.ts";
import { storageSizeText } from "./storageSize.ts";

const KIB = 1024;
const MIB = KIB ** 2;
const GIB = KIB ** 3;

/** The words for a size in one language. */
async function sizesIn(locale: "en" | "de", system: string) {
  await i18n.select(resolveLocaleSelection(locale, [system]));
  const snapshot = i18n.getSnapshot();
  const t = i18n.translator(snapshot, settingsDataMessages);
  const formatters = localeFormatters(snapshot.selection);
  return (bytes: number | null, status: "complete" | "bounded" | "unknown" = "complete") =>
    storageSizeText(bytes, status, t, formatters);
}

// The storage page of the web and the phone's both show these.
describe("storageSizeText", () => {
  it("counts in units of 1024, bytes without a fraction", async () => {
    const size = await sizesIn("en", "en-US");
    expect([0, 1, 512, KIB - 1].map((bytes) => size(bytes))).toEqual([
      "0 B",
      "1 B",
      "512 B",
      "1,023 B",
    ]);
    expect([KIB, 1.5 * KIB, 9 * MIB, 2.5 * GIB, 3 * KIB ** 4].map((bytes) => size(bytes))).toEqual([
      "1.0 KiB",
      "1.5 KiB",
      "9.0 MiB",
      "2.5 GiB",
      "3.0 TiB",
    ]);
    // There is no larger unit.
    expect(size(2 * KIB ** 5)).toBe("2,048.0 TiB");
    // The unit follows the size, not the rounded number.
    expect(size(MIB - 1)).toBe("1,024.0 KiB");
  });

  it("says what was not measured, or not completely", async () => {
    const size = await sizesIn("en", "en-US");
    expect(size(null)).toBe("Size unavailable");
    expect(size(MIB, "unknown")).toBe("Size unavailable");
    expect(size(MIB, "bounded")).toBe("At least 1.0 MiB");
  });

  it("writes German numbers and words in German", async () => {
    const size = await sizesIn("de", "de-DE");
    expect([0, KIB - 1, 1.5 * KIB, 9 * MIB, 2.5 * GIB].map((bytes) => size(bytes))).toEqual([
      "0 B",
      "1.023 B",
      "1,5 KiB",
      "9,0 MiB",
      "2,5 GiB",
    ]);
    expect(size(null)).toBe("Größe nicht verfügbar");
    expect(size(MIB, "bounded")).toBe("Mindestens 1,0 MiB");
  });
});
