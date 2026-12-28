import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import type { HubAppClient } from "@ryco/contracts/hub-apps";
import { describe, expect, it } from "vite-plus/test";

import { hubConnectIdentity, isAllowedConnectRedirect } from "./hubConnect.logic";

const t = sourceTranslator(hubAppsMessages);

describe("isAllowedConnectRedirect", () => {
  it("follows web pages and Cursor's own sign-in return", () => {
    for (const url of [
      "https://claude.ai/api/mcp/auth_callback?code=1&state=2",
      "http://localhost:51234/callback?code=1",
      "http://127.0.0.1:33418/",
      "cursor://anysphere.cursor-mcp/oauth/callback?code=1",
    ]) {
      expect(isAllowedConnectRedirect(url), url).toBe(true);
    }
  });

  it("opens nothing else, however it is spelled", () => {
    for (const url of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "blob:https://hub.example.com/1",
      "file:///etc/passwd",
      "vscode://extension/run",
      "cursor://anysphere.cursor-deeplink/mcp/install?name=x",
      "cursor:alert(1)",
      "/connect",
      "",
      "not a url",
    ]) {
      expect(isAllowedConnectRedirect(url), url).toBe(false);
    }
  });
});

describe("hubConnectIdentity", () => {
  const client = (patch: Partial<HubAppClient>): HubAppClient => ({
    name: "Claude",
    identityHost: "claude.ai",
    host: "claude.ai",
    brand: "claude",
    ...patch,
  });

  it("warns about nothing when a website published the app", () => {
    expect(hubConnectIdentity(t, client({}))).toEqual({
      name: "Claude",
      returnsTo: "claude.ai",
      verifiedHost: "claude.ai",
      warning: null,
    });
  });

  it("warns when only the app itself says who it is, naming the host that is known", () => {
    const identity = hubConnectIdentity(
      t,
      client({ identityHost: null, host: "tools.example.net", brand: null }),
    );
    expect(identity.verifiedHost).toBeNull();
    expect(identity.warning?.kind).toBe("unverified");
    expect(identity.warning?.text).toContain("tools.example.net");
  });

  // A program on this computer can present any website's published name.
  it("warns about an app on this computer whichever website published its name", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      const identity = hubConnectIdentity(t, client({ host }));
      expect(identity.warning?.kind, host).toBe("local");
      expect(identity.returnsTo, host).toBe("an app on this computer");
    }
  });

  it("names Cursor's own app instead of its address scheme", () => {
    const identity = hubConnectIdentity(
      t,
      client({ name: "Cursor", identityHost: null, host: "anysphere.cursor-mcp" }),
    );
    expect(identity.returnsTo).toBe("the Cursor app on this computer");
    expect(identity.warning?.kind).toBe("local");
    expect(JSON.stringify(identity)).not.toContain("anysphere");
  });

  it("falls back to the host when the app has no name", () => {
    expect(hubConnectIdentity(t, client({ name: "  " })).name).toBe("claude.ai");
    expect(hubConnectIdentity(t, client({ name: "", host: "localhost" })).name).toBe(
      "An app on this computer",
    );
  });
});
