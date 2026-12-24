import { describe, expect, it } from "vite-plus/test";

import { withoutPrivateText } from "./privateText.ts";

describe("withoutPrivateText", () => {
  it.each([
    ["connect ECONNREFUSED 192.168.1.5:3773", "connect ECONNREFUSED …"],
    ["connect to fe80::1c2d:3e4f failed", "connect to … failed"],
    ["wss://my-mac.tail1234.ts.net:3773/ws failed", "wss://…/ws failed"],
    ["https://hub.example.com refused", "https://… refused"],
    ["Cannot find my-mac.local:3773", "Cannot find …"],
    ["Invalid pairing code ABCD-EFGH-JKLM", "Invalid pairing code …"],
    ["pairing token ABCD2345EFGH rejected", "pairing token … rejected"],
    ["refused ABCD2345EFGH", "refused …"],
    ["Invalid code ABCDEFGHJKLM", "Invalid code …"],
    ["Invalid token abc123def456", "Invalid token …"],
    ["connect my-mac:3773 or studio.fritz.box:3773", "connect … or …"],
    ["Compare 12345 67890 12345", "Compare …"],
    ["Authorization: Bearer abc123def456", "Authorization: Bearer …"],
    ["accessToken=abc123, next", "accessToken: …, next"],
    ["Mail to someone@example.com failed", "Mail to … failed"],
    ['Unexpected token in "the secret plan"', 'Unexpected token in "…"'],
    ['Unexpected token in "the secret plan is to', 'Unexpected token in "…"'],
    ["Cannot read 'what I wrote to it'", "Cannot read '…'"],
    ["key sk-abcdefghij0123456789 was refused", "key … was refused"],
  ])("takes what is private out of %s", (text, expected) => {
    expect(withoutPrivateText(text)).toBe(expected);
    expect(withoutPrivateText(expected)).toBe(expected);
  });

  it.each([
    "TypeError: undefined is not an object (evaluating 'a.b.c')",
    "Cannot read 'state.app.settings'",
    "connect ECONNREFUSED",
    "Unknown token identifier in keyboard code",
    "at render (ryco-core.js:1234:567)",
    "at SwiftUI + 0x00bc614e",
    "Signal 11. Exception type 1. Version 0.1.0 (42)",
    "Unexpected token in JSON at position 4",
  ])("keeps %s", (text) => {
    expect(withoutPrivateText(text)).toBe(text);
  });
});
