import type { NativeAuthorizationBrowserResult } from "@ryco/client-runtime/platform";
import type { AuthorizationBrowserPort } from "@ryco/mobile-core/platform/hubHost";

type WebBrowserModule = typeof import("expo-web-browser");

function browserResult(
  result: Awaited<ReturnType<WebBrowserModule["openAuthSessionAsync"]>>,
): NativeAuthorizationBrowserResult {
  if (result.type === "success" && typeof result.url === "string") {
    return { type: "success", url: result.url };
  }
  if (result.type === "locked") return { type: "locked" };
  return { type: result.type === "dismiss" ? "dismiss" : "cancel" };
}

export function createMobileAuthorizationBrowser(
  loadBrowser: () => Promise<WebBrowserModule>,
): AuthorizationBrowserPort {
  return {
    open: async (url, callbackUri, signal) => {
      const browser = await loadBrowser();
      if (signal?.aborted) return { type: "cancel" };

      const pending = browser.openAuthSessionAsync(url, callbackUri, {
        // Reusing the system browser's Hub session is the purpose of this handoff.
        // The app never reads that cookie store and adopts only a one-time code.
        preferEphemeralSession: false,
        preferUniversalLinks: false,
      });
      if (!signal) return browserResult(await pending);

      return await new Promise<NativeAuthorizationBrowserResult>((resolve, reject) => {
        let settled = false;
        const finish = (result: NativeAuthorizationBrowserResult) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", abort);
          resolve(result);
        };
        const abort = () => {
          if (settled) return;
          try {
            browser.dismissAuthSession();
          } catch {
            // The session may already have closed. Cancellation remains bounded.
          }
          finish({ type: "cancel" });
        };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
        void pending
          .then((result) => finish(browserResult(result)))
          .catch((cause: unknown) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", abort);
            reject(cause);
          });
      });
    },
  };
}

export const mobileAuthorizationBrowser = createMobileAuthorizationBrowser(
  () => import("expo-web-browser"),
);
