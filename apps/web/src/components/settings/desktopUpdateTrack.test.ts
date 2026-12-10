import { i18n } from "@ryco/client-runtime/i18n";
import { settingsUpdatesMessages } from "@ryco/client-runtime/i18n/messages/settingsUpdates";
import { describe, expect, it } from "vite-plus/test";

import { describeDesktopUpdateTrack } from "./desktopUpdateTrack";

const t = i18n.translator(i18n.getSnapshot(), settingsUpdatesMessages);

describe("describeDesktopUpdateTrack", () => {
  it("names the track of each app, with no switch between them", () => {
    expect(describeDesktopUpdateTrack({ channel: "latest", currentVersion: "0.1.37" }, t)).toEqual({
      label: "Stable",
      description: expect.stringContaining("separate app, Ryco Nightly"),
    });
    expect(
      describeDesktopUpdateTrack(
        {
          channel: "nightly",
          currentVersion: "0.1.38-nightly.20261101.4",
        },
        t,
      ),
    ).toEqual({ label: "Nightly", description: expect.stringContaining("its own data") });
  });

  it("tells an in-place nightly that it moves to the next stable release", () => {
    expect(
      describeDesktopUpdateTrack(
        { channel: "latest", currentVersion: "0.1.37-nightly.20261031.2" },
        t,
      ).description,
    ).toContain("moves to the next stable release");
  });
});
