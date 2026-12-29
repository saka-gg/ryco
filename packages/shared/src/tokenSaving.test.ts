import { DEFAULT_SERVER_SETTINGS } from "@ryco/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { migrateLegacyServerSettings } from "./serverSettings.ts";
import { readShareableSettingValue } from "./settingsSharing.ts";
import { effectiveTokenMode, tokenSavingOn } from "./tokenSaving.ts";

const settings = (patch: Partial<typeof DEFAULT_SERVER_SETTINGS>) => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...patch,
});

describe("token saving", () => {
  it("is off where nobody chose, and on where a default mode was picked before the switch", () => {
    expect(tokenSavingOn(DEFAULT_SERVER_SETTINGS)).toBe(false);
    expect(tokenSavingOn(settings({ defaultAgentTokenMode: "balanced" }))).toBe(true);
    expect(tokenSavingOn(settings({ defaultAgentTokenMode: "balanced", tokenSaving: false }))).toBe(
      false,
    );
    // What the devices share is what applies, not whether somebody chose.
    expect(
      readShareableSettingValue(settings({ defaultAgentTokenMode: "balanced" }), "tokenSaving"),
    ).toBe(true);
  });

  it("applies a stored mode only while it is on", () => {
    expect(effectiveTokenMode(settings({ tokenSaving: true }), "aggressive")).toBe("aggressive");
    expect(effectiveTokenMode(settings({ tokenSaving: true }), undefined)).toBe("off");
    expect(effectiveTokenMode(settings({ tokenSaving: false }), "aggressive")).toBe("off");
  });

  it("stays on for a settings file with a picked mode, also once its default is Off", () => {
    expect(migrateLegacyServerSettings({ defaultAgentTokenMode: "aggressive" })).toEqual({
      defaultAgentTokenMode: "aggressive",
      tokenSaving: true,
    });
    for (const untouched of [
      {},
      { defaultAgentTokenMode: "off" },
      { defaultAgentTokenMode: "balanced", tokenSaving: false },
    ]) {
      expect(migrateLegacyServerSettings(untouched)).toBe(untouched);
    }
  });
});
