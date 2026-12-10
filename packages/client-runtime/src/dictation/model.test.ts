import { describe, expect, it } from "vite-plus/test";

import {
  applyDictationResult,
  chooseDictationLocale,
  composeDictationDraft,
  describeDictationError,
  DICTATION_LEVEL_SAMPLES,
  dictationTranscriptText,
  EMPTY_DICTATION_TRANSCRIPT,
  formatDictationElapsed,
  normalizeDictationVolume,
  pushDictationLevel,
  dictationLocaleCandidates,
  resolveDictationLocale,
  dictationElapsedTickDelayMs,
} from "./model.ts";

describe("applyDictationResult", () => {
  it("revises the open segment and appends final ones", () => {
    let transcript = EMPTY_DICTATION_TRANSCRIPT;
    transcript = applyDictationResult(transcript, { text: "fix the", isFinal: false });
    transcript = applyDictationResult(transcript, { text: "fix the login", isFinal: false });
    expect(dictationTranscriptText(transcript)).toBe("fix the login");
    transcript = applyDictationResult(transcript, { text: "Fix the login.", isFinal: true });
    transcript = applyDictationResult(transcript, { text: " Then run", isFinal: false });
    expect(dictationTranscriptText(transcript)).toBe("Fix the login. Then run");
    transcript = applyDictationResult(transcript, { text: "", isFinal: true });
    expect(dictationTranscriptText(transcript)).toBe("Fix the login.");
  });
});

describe("composeDictationDraft", () => {
  it("inserts at the caret with spaces around the spoken words", () => {
    expect(composeDictationDraft({ text: "Please now", start: 6, end: 6 }, "fix it")).toEqual({
      text: "Please fix it now",
      cursor: 13,
    });
    expect(composeDictationDraft({ text: "", start: 0, end: 0 }, "hello")).toEqual({
      text: "hello",
      cursor: 5,
    });
  });

  it("replaces a selection and leaves the draft alone when nothing was said", () => {
    expect(composeDictationDraft({ text: "a XX b", start: 2, end: 4 }, "word").text).toBe(
      "a word b",
    );
    expect(composeDictationDraft({ text: "keep", start: 4, end: 4 }, "")).toEqual({
      text: "keep",
      cursor: 4,
    });
  });
});

describe("level meter", () => {
  it("maps the iOS level range and keeps the newest samples", () => {
    expect(normalizeDictationVolume(-2)).toBe(0);
    expect(normalizeDictationVolume(10)).toBe(1);
    expect(normalizeDictationVolume(4)).toBeCloseTo(0.5);
    expect(normalizeDictationVolume(Number.NaN)).toBe(0);
    let levels: ReadonlyArray<number> = [];
    for (let index = 0; index < DICTATION_LEVEL_SAMPLES + 3; index += 1) {
      levels = pushDictationLevel(levels, index);
    }
    expect(levels).toHaveLength(DICTATION_LEVEL_SAMPLES);
    expect(levels.at(-1)).toBe(DICTATION_LEVEL_SAMPLES + 2);
  });

  it("formats the elapsed time", () => {
    expect(formatDictationElapsed(65.7)).toBe("1:05");
  });
});

describe("resolveDictationLocale", () => {
  it("prefers the exact locale, then the same language", () => {
    const supported = ["en-US", "en-GB", "de-DE", "fr-FR"];
    expect(resolveDictationLocale(["en_GB"], supported)).toBe("en-GB");
    expect(resolveDictationLocale(["de-AT"], supported)).toBe("de-DE");
    expect(resolveDictationLocale(["xx-YY", "fr"], supported)).toBe("fr-FR");
    expect(resolveDictationLocale(["xx"], supported)).toBeNull();
  });

  it("picks the region, then the language's home locale, not the first of the list", () => {
    const supported = ["de-AT", "de-CH", "de-DE", "en-AE", "en-AU", "en-GB", "en-US"];
    expect(resolveDictationLocale(["en-DE"], supported)).toBe("en-US");
    expect(resolveDictationLocale(["de-CH"], supported)).toBe("de-CH");
    expect(resolveDictationLocale(["de"], supported)).toBe("de-DE");
    expect(resolveDictationLocale(["en-GB"], supported)).toBe("en-GB");
  });
});

describe("chooseDictationLocale", () => {
  it("needs an on-device locale and follows the system languages", () => {
    expect(chooseDictationLocale({ locales: ["en-US"] }, null)).toEqual({
      ok: false,
      code: "service-not-allowed",
    });
    expect(
      chooseDictationLocale(
        {
          locales: [],
          onDeviceLocales: ["de-DE", "en-US"],
          preferredLanguages: ["de-DE", "en-DE"],
        },
        "en-DE",
      ),
    ).toEqual({ ok: true, lang: "de-DE" });
    expect(
      chooseDictationLocale(
        { locales: [], onDeviceLocales: ["ja-JP"], preferredLanguages: ["de-DE"] },
        "en-DE",
      ),
    ).toEqual({ ok: false, code: "language-not-supported" });
  });
});

describe("dictationLocaleCandidates", () => {
  it("tries the system languages first, then the app locale, then English", () => {
    expect(dictationLocaleCandidates(["de-DE", "en-DE"], "en-DE")).toEqual([
      "de-DE",
      "en-DE",
      "en-US",
    ]);
    expect(dictationLocaleCandidates(undefined, null)).toEqual(["en-US"]);
  });
});

describe("describeDictationError", () => {
  it("stays quiet for a cancel or silence and points denied permissions to Settings", () => {
    const phone = { surface: "phone" } as const;
    expect(describeDictationError("aborted", phone)).toBeNull();
    expect(describeDictationError("no-speech", phone)).toBeNull();
    expect(describeDictationError("not-allowed", phone)?.action).toBe("settings");
    expect(describeDictationError("network", phone)?.message).toContain("never sends your voice");
  });

  it("words permissions and services for the browser and desktop", () => {
    expect(describeDictationError("not-allowed", { surface: "browser" })).toEqual({
      message: "Allow microphone access for this site in your browser to dictate.",
      action: null,
    });
    expect(describeDictationError("not-allowed", { surface: "desktop" })?.action).toBe("settings");
    expect(describeDictationError("unsupported", { surface: "browser" })?.action).toBe(
      "voice-settings",
    );
    expect(
      describeDictationError("missing-key", { surface: "desktop", provider: "openai" })?.message,
    ).toContain("OpenAI has no API key");
    expect(describeDictationError("cancelled", { surface: "browser" })).toBeNull();
  });
});

describe("dictationElapsedTickDelayMs", () => {
  it("wakes on the recording's next whole second, so the shown m:ss re-renders once a second", () => {
    // A 250 ms timer re-rendered the bar four times per shown second.
    expect(dictationElapsedTickDelayMs(0)).toBe(1000);
    expect(dictationElapsedTickDelayMs(250)).toBe(750);
    expect(dictationElapsedTickDelayMs(1999)).toBe(1);
    expect(dictationElapsedTickDelayMs(2000)).toBe(1000);
  });
});
