import type { AppLifecycleEvent } from "@ryco/client-runtime/platform";
import { describe, expect, it } from "vite-plus/test";

import { createPhoneLifecycle } from "./phoneLifecycle.ts";

function listening() {
  const lifecycle = createPhoneLifecycle();
  const events: AppLifecycleEvent[] = [];
  lifecycle.subscribe((event) => events.push(event));
  return { lifecycle, events };
}

// The rest of the rules are tested through the Expo app's `appLifecycle.test.ts`.
describe("the phone lifecycle", () => {
  it("resumes on active only, and only from the background", () => {
    const { lifecycle, events } = listening();
    for (const phase of ["inactive", "active"]) lifecycle.reportPhase(phase);
    expect(events).toEqual([]);
    lifecycle.reportPhase("background");
    expect(lifecycle.isForeground()).toBe(false);
    for (const phase of ["background", "inactive", "active"]) lifecycle.reportPhase(phase);
    expect(lifecycle.isForeground()).toBe(true);
    expect(events).toEqual(["background", "foreground", "resume"]);
  });

  it("tells a change of network from losing it and from an unknown one", () => {
    const { lifecycle, events } = listening();
    for (const path of ["wifi", "wifi", "cellular", null, "wifi"]) {
      lifecycle.reportNetwork({ online: true, path });
    }
    expect(events).toEqual(["network-changed"]);
    lifecycle.reportNetwork({ online: false, path: "wifi" });
    expect(lifecycle.isOnline()).toBe(false);
    lifecycle.reportNetwork({ online: true, path: "cellular" });
    expect(events).toEqual(["network-changed", "offline", "online"]);
  });
});
