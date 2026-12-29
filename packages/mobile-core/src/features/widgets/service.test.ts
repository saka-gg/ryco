import { describe, expect, it } from "vite-plus/test";

import { createFakeWidgets, startFakeHost } from "../../../test/support/fakeHost.ts";
import { eventually } from "../../../test/support/eventually.ts";

describe("widgets of a locked app", () => {
  it("empties the widgets and ends the cards an earlier launch left", async () => {
    const widgets = createFakeWidgets(["agent-activity"]);
    widgets.timelines.set("agent-activity", { v: 1, entries: [] });
    widgets.cards.set("card-0", {});
    const host = startFakeHost({ widgets });
    try {
      await eventually(() => {
        expect(widgets.timelines.size).toBe(0);
        expect(widgets.cards.size).toBe(0);
      });
    } finally {
      host.dispose();
    }
  });
});
