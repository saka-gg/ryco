import { describe, expect, it } from "vite-plus/test";

import {
  canonicalLocaleTag,
  matchSupportedLocale,
  resolveLocaleSelection,
  SUPPORTED_LOCALES,
  SYSTEM_LANGUAGE,
} from "./locales.ts";

describe("locales", () => {
  it("lists English first, as the source every other locale translates", () => {
    expect(SUPPORTED_LOCALES[0]).toMatchObject({ code: "en", review: "source" });
    expect(new Set(SUPPORTED_LOCALES.map((locale) => locale.code)).size).toBe(
      SUPPORTED_LOCALES.length,
    );
  });

  it("canonicalizes tags and rejects unusable ones", () => {
    expect(canonicalLocaleTag("de_at")).toBe("de-AT");
    expect(canonicalLocaleTag("  ")).toBeNull();
    expect(canonicalLocaleTag("not a tag")).toBeNull();
  });

  it("matches a region or extension to its language", () => {
    expect(matchSupportedLocale("de-CH")).toBe("de");
    expect(matchSupportedLocale("en-u-hc-h23")).toBe("en");
    expect(matchSupportedLocale("fr-FR")).toBeNull();
  });

  it("follows the first system language Ryco has", () => {
    const selection = resolveLocaleSelection(SYSTEM_LANGUAGE, ["fr-FR", "de-AT", "en-US"]);
    expect(selection).toEqual({
      preference: SYSTEM_LANGUAGE,
      locale: "de",
      regionalLocale: "fr-FR",
      direction: "ltr",
    });
  });

  it("prefers an explicit choice and keeps the system's region", () => {
    expect(resolveLocaleSelection("de", ["en-GB"])).toMatchObject({
      locale: "de",
      regionalLocale: "en-GB",
    });
  });

  it("reads a choice this build lacks, or no system language, as the system's or English", () => {
    expect(resolveLocaleSelection("xx-future", ["de-DE"]).locale).toBe("de");
    expect(resolveLocaleSelection(SYSTEM_LANGUAGE, [])).toMatchObject({
      locale: "en",
      regionalLocale: "en",
    });
  });
});
