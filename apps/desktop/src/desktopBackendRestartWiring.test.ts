import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

/**
 * A source check, as `appWindowsWiring.test.ts` makes them: main.ts cannot be loaded in a test.
 * Ending the relay transports for good here left every machine reached over the Hub dead after
 * the app's own backend restarted, until the app was started again.
 */
describe("main.ts when the app's own backend restarts", () => {
  it("ends the machines' relay transports as ones to connect again", () => {
    const main = readFileSync(join(import.meta.dirname, "main.ts"), "utf8");
    const start = main.indexOf("function resumeDesktopHostedIdentityForBackend(");
    const body = main.slice(start, main.indexOf("\n}\n", start));
    expect(body).toContain("desktopWorkspaceRelayManager?.closeAll()");
    expect(body).not.toContain("desktopWorkspaceRelayManager?.dispose()");
  });
});
