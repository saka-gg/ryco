import { describe, expect, it } from "vitest";
import type { DesktopKeepAwakeState } from "@ryco/contracts";
import { i18n } from "@ryco/client-runtime/i18n";
import { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";

import {
  describeDesktopKeepAwake,
  desktopDeviceKind,
  desktopKeepAwakeModeOptions,
} from "./desktopKeepAwake.logic";

const t = i18n.translator(i18n.getSnapshot(), settingsComputerUseMessages);

const state = (overrides: Partial<DesktopKeepAwakeState> = {}): DesktopKeepAwakeState => ({
  mode: "reachable-or-working",
  reachable: true,
  agentWorking: false,
  onBattery: false,
  active: true,
  ...overrides,
});

describe("desktopDeviceKind", () => {
  it("names the machine without assuming a Mac", () => {
    expect(desktopDeviceKind("MacIntel")).toBe("mac");
    expect(desktopDeviceKind("Linux x86_64")).toBe("computer");
    expect(desktopDeviceKind("Win32")).toBe("computer");
  });
});

describe("desktopKeepAwakeModeOptions", () => {
  it("offers every mode once", () => {
    expect(desktopKeepAwakeModeOptions(t).map((option) => option.value)).toEqual([
      "off",
      "reachable",
      "reachable-or-working",
    ]);
  });
});

describe("describeDesktopKeepAwake", () => {
  it("explains each state of the hold", () => {
    expect(describeDesktopKeepAwake(null, "mac", t)).toBe("Loading…");
    expect(describeDesktopKeepAwake(state({ mode: "off", active: false }), "mac", t)).toBe(
      "This Mac may sleep when idle. Running chats pause and devices that reach it lose access until it wakes.",
    );
    expect(
      describeDesktopKeepAwake(
        state({ mode: "reachable", reachable: false, agentWorking: true, active: false }),
        "computer",
        t,
      ),
    ).toBe(
      "Turns on once other devices can reach this computer through the Hub, the network, or Tailscale.",
    );
    expect(
      describeDesktopKeepAwake(state({ reachable: false, active: false }), "computer", t),
    ).toBe(
      "Turns on while agents work, or once other devices can reach this computer through the Hub, the network, or Tailscale.",
    );
    expect(describeDesktopKeepAwake(state({ onBattery: true, active: false }), "mac", t)).toMatch(
      /^Paused on battery power/,
    );
    expect(
      describeDesktopKeepAwake(
        state({ reachable: false, agentWorking: true, onBattery: true, active: false }),
        "mac",
        t,
      ),
    ).toMatch(/^Paused on battery power/);
    expect(describeDesktopKeepAwake(state(), "mac", t)).toBe(
      "Ryco keeps this Mac awake so other devices can reach it. The display can still sleep.",
    );
    expect(
      describeDesktopKeepAwake(state({ reachable: false, agentWorking: true }), "mac", t),
    ).toBe("Ryco keeps this Mac awake while agents work. The display can still sleep.");
    expect(describeDesktopKeepAwake(state({ active: false }), "mac", t)).toBe(
      "Ryco keeps this Mac awake while it is plugged in.",
    );
  });
});
