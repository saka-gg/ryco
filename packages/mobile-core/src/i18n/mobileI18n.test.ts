import { describe, expect, it } from "vite-plus/test";
import type { LocaleSelection } from "@ryco/client-runtime/i18n";

import { startMobileI18n } from "./mobileI18n.ts";

function harness(input: { device: string[]; preference?: string }) {
  const selections: LocaleSelection[] = [];
  let device = input.device;
  let preference = input.preference;
  const preferenceListeners = new Set<() => void>();
  const frontListeners = new Set<(inFront: boolean) => void>();
  const stop = startMobileI18n({
    runtime: {
      select: async (selection) => {
        selections.push(selection);
      },
    },
    deviceLanguages: () => device,
    languagePreference: () => preference,
    subscribePreferences: (listener) => {
      preferenceListeners.add(listener);
      return () => preferenceListeners.delete(listener);
    },
    subscribeAppInFront: (listener) => {
      frontListeners.add(listener);
      return () => frontListeners.delete(listener);
    },
  });
  return {
    selections,
    stop,
    setPreference(next: string | undefined) {
      preference = next;
      for (const listener of preferenceListeners) listener();
    },
    setDevice(next: string[]) {
      device = next;
    },
    comeToFront() {
      for (const listener of frontListeners) listener(true);
    },
  };
}

describe("startMobileI18n", () => {
  it("follows the device's languages while the setting is unset", () => {
    const app = harness({ device: ["de-AT", "en-US"] });
    expect(app.selections.at(-1)).toMatchObject({ locale: "de", preference: "system" });
  });

  it("lets the app's setting override the device", () => {
    const app = harness({ device: ["de-DE"], preference: "en" });
    expect(app.selections.at(-1)?.locale).toBe("en");
    app.setPreference("de");
    expect(app.selections.at(-1)?.locale).toBe("de");
    app.setPreference(undefined);
    expect(app.selections.at(-1)).toMatchObject({ locale: "de", preference: "system" });
  });

  it("falls back to English for a device language Ryco does not ship", () => {
    const app = harness({ device: ["fr-FR"] });
    expect(app.selections.at(-1)?.locale).toBe("en");
  });

  it("reads the device again when the app comes to the front, and only selects on a change", () => {
    const app = harness({ device: ["en-US"] });
    const before = app.selections.length;
    app.comeToFront();
    expect(app.selections.length).toBe(before);
    app.setDevice(["de-CH"]);
    app.comeToFront();
    expect(app.selections.at(-1)?.locale).toBe("de");
  });

  it("stops following once stopped", () => {
    const app = harness({ device: ["en-US"] });
    app.stop();
    const before = app.selections.length;
    app.setPreference("de");
    expect(app.selections.length).toBe(before);
  });
});
