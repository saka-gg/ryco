import { describe, expect, it, vi } from "vite-plus/test";

import {
  createMobileNativeAuthorization,
  mobileAuthorizationCallbackUri,
} from "./nativeAuthorization.ts";

function authorization() {
  const open = vi.fn(async () => ({
    type: "success" as const,
    url: "ryco-dev://hosted/complete?code=x",
  }));
  const service = createMobileNativeAuthorization({
    variant: () => "development",
    deviceLabel: () => "Test phone",
    browser: () => ({ open }),
  });
  return { open, service };
}

describe("mobile native authorization adapter", () => {
  it("uses one exact callback URI per app variant", () => {
    expect(mobileAuthorizationCallbackUri("development")).toBe("ryco-dev://hosted/complete");
    expect(mobileAuthorizationCallbackUri("preview")).toBe("ryco-preview://hosted/complete");
    expect(mobileAuthorizationCallbackUri("production")).toBe("ryco://hosted/complete");
  });

  it("supplies entropy, SHA-256, and the bounded public device label", async () => {
    const { service } = authorization();

    expect(service.callbackUri()).toBe("ryco-dev://hosted/complete");
    expect(service.deviceLabel()).toBe("Test phone");
    const [first, second] = [await service.randomBytes(32), await service.randomBytes(32)];
    expect(first).toHaveLength(32);
    expect(first).not.toEqual(second);
    const message = new TextEncoder().encode("abc");
    expect(await service.sha256(message)).toEqual(
      new Uint8Array(await crypto.subtle.digest("SHA-256", message)),
    );
  });

  it("opens nothing for an attempt that is already cancelled", async () => {
    const { open, service } = authorization();
    const controller = new AbortController();
    const args = ["https://hub.example/native/authorize/id", "ryco-dev://hosted/complete"] as const;

    await expect(service.openSystemBrowser(...args, controller.signal)).resolves.toMatchObject({
      type: "success",
    });
    controller.abort();
    await expect(service.openSystemBrowser(...args, controller.signal)).resolves.toEqual({
      type: "cancel",
    });
    expect(open).toHaveBeenCalledTimes(1);
  });
});
