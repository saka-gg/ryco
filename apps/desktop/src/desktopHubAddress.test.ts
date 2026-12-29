import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveDesktopHubAddress } from "./desktopHubAddress.ts";
import {
  DEFAULT_DESKTOP_SETTINGS,
  readDesktopSettings,
  resolveDesktopHubConnectorLaunch,
  setDesktopHubPreference,
  writeDesktopSettings,
} from "./desktopSettings.ts";

const RYCO = "https://app.ryco.space";
const OWN = "https://hub.example.com";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) FS.rmSync(root, { recursive: true, force: true });
});

/** One launch over a settings file, as main reads and writes it. */
function launch(input: { readonly environment?: string; readonly file?: string }) {
  let file = input.file;
  if (file === undefined) {
    roots.push(FS.mkdtempSync(Path.join(OS.tmpdir(), "ryco-hub-address-")));
    file = Path.join(roots.at(-1)!, "desktop-settings.json");
  }
  const saved = readDesktopSettings(file, "0.1.75");
  const warn = vi.fn<(message: string) => void>();
  const address = resolveDesktopHubAddress({
    environment: input.environment,
    saved: saved.hubOrigin,
    warn,
  });
  let settings = address.inUse(saved);
  return {
    file,
    warn,
    settings: () => settings,
    source: () => address.source(settings),
    change: (input: Parameters<typeof setDesktopHubPreference>[1]) => {
      settings = setDesktopHubPreference(settings, input);
      writeDesktopSettings(file, address.stored(settings));
    },
  };
}

describe("the desktop's Hub address", () => {
  it("is app.ryco.space without being asked", () => {
    for (const environment of [undefined, "", "  "]) {
      const app = launch({ ...(environment === undefined ? {} : { environment }) });
      expect(app.settings().hubOrigin).toBe(RYCO);
      expect(app.source()).toBe("default");
      expect(app.warn).not.toHaveBeenCalled();
    }
  });

  it("is the environment's for this launch, and never reaches the settings file", () => {
    const app = launch({ environment: " Hub.Example.com/ " });
    expect(app.settings().hubOrigin).toBe(OWN);
    expect(app.source()).toBe("environment");
    expect(resolveDesktopHubConnectorLaunch(app.settings())).toMatchObject({ origin: OWN });

    app.change({ enabled: true, nodeName: "Studio" });
    expect(app.settings()).toMatchObject({ hubOrigin: OWN, hubNodeName: "Studio" });
    expect(FS.readFileSync(app.file, "utf8")).not.toContain("hub.example.com");

    // Started without it again, everything else is as it was left.
    const next = launch({ file: app.file });
    expect(next.settings()).toMatchObject({
      hubOrigin: RYCO,
      hubNodeName: "Studio",
      hubConnectorEnabled: true,
    });
  });

  it("ignores a value that is no Hub address, and logs why without the value", () => {
    const app = launch({ environment: "https://user:secret@hub.example.com" });
    expect(app.settings()).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(app.warn.mock.calls).toEqual([["RYCO_HUB_ORIGIN is ignored: has_credentials"]]);
  });

  it("keeps an address an earlier version saved until the person drops it", () => {
    const first = launch({});
    FS.writeFileSync(first.file, JSON.stringify({ hubOrigin: OWN, hubConnectorEnabled: true }));

    const app = launch({ file: first.file });
    expect(app.settings().hubOrigin).toBe(OWN);
    expect(app.source()).toBe("saved");

    // Another address from the environment does not replace it.
    const elsewhere = launch({ file: first.file, environment: "https://other.example" });
    expect(elsewhere.source()).toBe("environment");
    elsewhere.change({ nodeName: "Studio" });
    expect(launch({ file: first.file }).settings().hubOrigin).toBe(OWN);

    app.change({ resetOrigin: true });
    expect(app.source()).toBe("default");
    expect(launch({ file: first.file }).settings()).toMatchObject({
      hubOrigin: RYCO,
      hubConnectorEnabled: true,
    });
  });
});
