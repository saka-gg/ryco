import { describe, expect, it, vi } from "vite-plus/test";

import { createMobileAuthorizationBrowser } from "./authorizationBrowser";

describe("the system browser sign-in", () => {
  it("opens a reusable system-browser session and returns only its callback", async () => {
    const openAuthSessionAsync = vi.fn(async () => ({
      type: "success" as const,
      url: "ryco-dev://hosted/complete?code=x&state=y&handoff_id=z",
    }));
    const browser = createMobileAuthorizationBrowser(
      async () => ({ openAuthSessionAsync, dismissAuthSession: () => {} }) as never,
    );

    await expect(
      browser.open("https://hub.ryco.dev/native/authorize/id", "ryco-dev://hosted/complete"),
    ).resolves.toEqual({
      type: "success",
      url: "ryco-dev://hosted/complete?code=x&state=y&handoff_id=z",
    });
    expect(openAuthSessionAsync).toHaveBeenCalledWith(
      "https://hub.ryco.dev/native/authorize/id",
      "ryco-dev://hosted/complete",
      {
        preferEphemeralSession: false,
        preferUniversalLinks: false,
      },
    );
  });

  it("dismisses the browser and resolves as cancelled when the attempt is aborted", async () => {
    const dismissAuthSession = vi.fn();
    const pending = new Promise<never>(() => {});
    const browser = createMobileAuthorizationBrowser(
      async () =>
        ({
          openAuthSessionAsync: () => pending,
          dismissAuthSession,
        }) as never,
    );
    const controller = new AbortController();
    const result = browser.open(
      "https://hub.ryco.dev/native/authorize/id",
      "ryco-dev://hosted/complete",
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();

    await expect(result).resolves.toEqual({ type: "cancel" });
    expect(dismissAuthSession).toHaveBeenCalledTimes(1);
  });
});
