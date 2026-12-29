import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { describe, expect, it } from "vite-plus/test";

import { connectionOrigin, expiryLabel, lastUsedLabel, toolLabel } from "./hubAppDisplay.logic";

const NOW = Date.UTC(2026, 11, 27, 12);
const DAY = 86_400_000;
const t = sourceTranslator(hubAppsMessages);
const formatters = localeFormatters({ locale: "en", regionalLocale: "en-US" });

describe("expiryLabel", () => {
  it("always states a token's date, and its absence", () => {
    expect(expiryLabel(t, { kind: "token", expiresAt: null }, NOW)?.text).toBe("Never expires");
    expect(expiryLabel(t, { kind: "token", expiresAt: NOW + 62 * DAY }, NOW)).toEqual({
      text: "Expires in 62 days",
      soon: false,
    });
    expect(expiryLabel(t, { kind: "token", expiresAt: NOW + DAY / 2 }, NOW)).toEqual({
      text: "Expires within a day",
      soon: true,
    });
    expect(expiryLabel(t, { kind: "token", expiresAt: NOW - 1 }, NOW)?.text).toBe("Expired");
  });

  // Each use renews a signed-in app, so its date is no news until nobody used it for long.
  it("mentions a signed-in app's end only in its last week", () => {
    expect(expiryLabel(t, { kind: "oauth", expiresAt: null }, NOW)).toBeNull();
    expect(expiryLabel(t, { kind: "oauth", expiresAt: NOW + 30 * DAY }, NOW)).toBeNull();
    expect(expiryLabel(t, { kind: "oauth", expiresAt: NOW + 5 * DAY }, NOW)?.text).toBe(
      "Expires in 5 days unless used",
    );
  });

  // Its access is still there; only signing in again brings it back to work.
  it("asks for a new sign-in once a signed-in app's has ended", () => {
    expect(expiryLabel(t, { kind: "oauth", expiresAt: NOW - DAY }, NOW)).toEqual({
      text: "Needs a new sign-in",
      soon: true,
    });
  });
});

describe("connectionOrigin", () => {
  const client = { name: "App", identityHost: null, host: "tools.example.net", brand: null };

  it("shows what the Hub can vouch for, in words", () => {
    expect(connectionOrigin(t, { kind: "token", client: null })).toBe("Access token");
    expect(connectionOrigin(t, { kind: "oauth", client })).toBe("tools.example.net");
    expect(
      connectionOrigin(t, { kind: "oauth", client: { ...client, identityHost: "claude.ai" } }),
    ).toBe("claude.ai");
    for (const host of ["localhost", "127.0.0.1", "anysphere.cursor-mcp"]) {
      expect(connectionOrigin(t, { kind: "oauth", client: { ...client, host } }), host).toBe(
        "On a computer of yours",
      );
    }
  });
});

describe("activity in words", () => {
  it("says when an app was used, or that it never was", () => {
    expect(lastUsedLabel(t, formatters, { lastUsedAt: null }, NOW)).toBe("Not used yet");
    const usedAgo = (ms: number) => lastUsedLabel(t, formatters, { lastUsedAt: NOW - ms }, NOW);
    expect(usedAgo(30_000)).toBe("Used just now");
    expect(usedAgo(5 * 60_000)).toBe("Used 5 min ago");
    expect(usedAgo(3 * 3_600_000)).toBe("Used 3 h ago");
    expect(usedAgo(DAY)).toBe("Used 1 d ago");
    expect(usedAgo(30 * DAY)).toBe("Used Nov 27");
    expect(usedAgo(400 * DAY)).toBe("Used Nov 22, 2025");
  });

  it("keeps the name of a tool it does not know", () => {
    expect(toolLabel(t, "start_thread")).toBe("Start a thread");
    expect(toolLabel(t, "something_new")).toBe("something_new");
  });
});
