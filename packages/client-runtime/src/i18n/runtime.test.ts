import { describe, expect, it } from "vite-plus/test";

import { resolveLocaleSelection, SYSTEM_LANGUAGE } from "./locales.ts";
import { defineMessages } from "./messages.ts";
import { createI18nRuntime, type LocaleBundle } from "./runtime.ts";

const messages = defineMessages("test", {
  title: "Settings",
  count: { one: "{count} setting", other: "{count} settings" },
  onlyEnglish: "English only",
});

const GERMAN: LocaleBundle = {
  test: {
    title: "Einstellungen",
    count: { one: "{count} Einstellung", other: "{count} Einstellungen" },
  },
};

const german = resolveLocaleSelection("de", ["de-DE"]);

describe("createI18nRuntime", () => {
  it("starts in English and translates once a locale's bundle has loaded", async () => {
    const runtime = createI18nRuntime({ de: () => Promise.resolve(GERMAN) });
    expect(runtime.translator(runtime.getSnapshot(), messages)("title")).toBe("Settings");
    const seen: string[] = [];
    runtime.subscribe(() => seen.push(runtime.getSnapshot().selection.locale));
    await runtime.select(german);
    const t = runtime.translator(runtime.getSnapshot(), messages);
    expect(seen).toEqual(["de"]);
    expect(t.locale).toBe("de");
    expect(t("title")).toBe("Einstellungen");
    expect(t("count", { count: 2 })).toBe("2 Einstellungen");
    // A key the locale lacks falls back to English.
    expect(t("onlyEnglish")).toBe("English only");
  });

  it("keeps one translator per snapshot and namespace", async () => {
    const runtime = createI18nRuntime({ de: () => Promise.resolve(GERMAN) });
    const before = runtime.getSnapshot();
    expect(runtime.translator(before, messages)).toBe(runtime.translator(before, messages));
    await runtime.select(german);
    expect(runtime.translator(runtime.getSnapshot(), messages)).not.toBe(
      runtime.translator(before, messages),
    );
  });

  it("publishes only the latest of overlapping selections", async () => {
    let finish: (bundle: LocaleBundle) => void = () => {};
    const runtime = createI18nRuntime({
      de: () => new Promise<LocaleBundle>((resolve) => (finish = resolve)),
    });
    const toGerman = runtime.select(german);
    const backToEnglish = runtime.select(resolveLocaleSelection("en", ["de-DE"]));
    finish(GERMAN);
    await Promise.all([toGerman, backToEnglish]);
    expect(runtime.getSnapshot().selection.locale).toBe("en");
  });

  it("shows English, and says so, when a bundle fails to load", async () => {
    const runtime = createI18nRuntime({ de: () => Promise.reject(new Error("offline")) });
    await runtime.select(german);
    const { selection, bundle } = runtime.getSnapshot();
    expect(selection).toMatchObject({ preference: "de", locale: "en", direction: "ltr" });
    expect(bundle).toBeNull();
  });

  it("does not publish an unchanged selection", async () => {
    const runtime = createI18nRuntime({ de: () => Promise.resolve(GERMAN) });
    let published = 0;
    runtime.subscribe(() => published++);
    await runtime.select(resolveLocaleSelection(SYSTEM_LANGUAGE, []));
    expect(published).toBe(0);
  });
});
