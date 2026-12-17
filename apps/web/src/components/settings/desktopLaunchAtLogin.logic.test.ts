import { describe, expect, it } from "vitest";
import type { DesktopLaunchAtLoginState } from "@ryco/contracts";
import { i18n } from "@ryco/client-runtime/i18n";
import { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";

import {
  describeDesktopLaunchAtLogin,
  launchAtLoginRequestRefused,
} from "./desktopLaunchAtLogin.logic";

const t = i18n.translator(i18n.getSnapshot(), settingsComputerUseMessages);

const state = (overrides: Partial<DesktopLaunchAtLoginState> = {}): DesktopLaunchAtLoginState => ({
  supported: true,
  enabled: false,
  requiresApproval: false,
  ...overrides,
});

describe("describeDesktopLaunchAtLogin", () => {
  it("says what a restart means for reaching this machine", () => {
    expect(describeDesktopLaunchAtLogin(state({ enabled: true }), "mac", t)).toBe(
      "Ryco starts in the background when you sign in to this Mac, so your other devices can reach it again after a restart.",
    );
    expect(describeDesktopLaunchAtLogin(state(), "computer", t)).toBe(
      "Ryco starts only when you open it. After a restart, your other devices cannot reach this computer until you do.",
    );
  });

  it("points at Login Items when macOS waits for approval", () => {
    expect(describeDesktopLaunchAtLogin(state({ requiresApproval: true }), "mac", t)).toContain(
      "Login Items",
    );
  });
});

describe("launchAtLoginRequestRefused", () => {
  it("flags only a request to turn on that the system ignored", () => {
    expect(launchAtLoginRequestRefused(true, state())).toBe(true);
    expect(launchAtLoginRequestRefused(true, state({ enabled: true }))).toBe(false);
    expect(launchAtLoginRequestRefused(true, state({ requiresApproval: true }))).toBe(false);
    expect(launchAtLoginRequestRefused(false, state())).toBe(false);
  });
});
