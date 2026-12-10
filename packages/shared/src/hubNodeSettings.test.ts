import { describe, expect, it } from "vite-plus/test";

import * as settings from "./hubNodeSettings.ts";
import * as identity from "./nodeIdentity.ts";

const outcome = (run: () => string) => {
  try {
    return { value: run() };
  } catch (error) {
    return { code: (error as { readonly code?: string }).code };
  }
};

describe("hubNodeSettings", () => {
  // nodeIdentity.ts keeps a copy of these rules for the Hub's build; the two must not drift.
  it("validates Hub origins exactly as nodeIdentity does", () => {
    for (const origin of [
      "https://hub.example.com",
      "https://hub.example.com:8443",
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://[::1]:3000",
      "http://hub.example.com",
      "https://hub.example.com/",
      "https://hub.example.com/path",
      "https://user:pass@hub.example.com",
      "https://hub.example.com?x=1",
      "https://hub.example.com#x",
      "HTTPS://HUB.EXAMPLE.COM",
      "ftp://hub.example.com",
      "not a url",
      "",
      `https://${"a".repeat(600)}.com`,
    ]) {
      expect(
        outcome(() => settings.canonicalizeHubOrigin(origin)),
        origin,
      ).toEqual(outcome(() => identity.canonicalizeHubOrigin(origin)));
    }
  });

  it("normalizes node names exactly as nodeIdentity does", () => {
    expect(settings.HUB_NODE_NAME_MAX_LENGTH).toBe(identity.HUB_NODE_NAME_MAX_LENGTH);
    for (const name of ["Mac mini", "  padded  ", "", "   ", "x".repeat(100), "x".repeat(101)]) {
      expect(
        outcome(() => settings.normalizeHubNodeName(name)),
        name,
      ).toEqual(outcome(() => identity.normalizeHubNodeName(name)));
    }
  });
});
