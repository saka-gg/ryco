import { ProviderDriverKind, type ProviderInstanceConfig } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { instanceOffersSignIn } from "./ProviderSignInOffer.logic";

function settings(driver: string, names: readonly string[] = []): ProviderInstanceConfig {
  return {
    driver: ProviderDriverKind.make(driver),
    // What a client gets for a sensitive variable: the name, and no value.
    environment: names.map((name) => ({ name, value: "", sensitive: true, valueRedacted: true })),
  };
}

// claudeInstanceSkipsLogin is tested with the shared rule (packages/shared/src/providerSignIn.test.ts).
describe("instanceOffersSignIn", () => {
  it("offers the drivers that sign in from Ryco", () => {
    for (const driver of ["codex", "claudeAgent", "cursor", "opencode"]) {
      expect(instanceOffersSignIn(driver, settings(driver)), driver).toBe(true);
      expect(instanceOffersSignIn(driver, undefined), driver).toBe(true);
    }
    expect(instanceOffersSignIn("acpRegistry", settings("acpRegistry"))).toBe(false);
    expect(instanceOffersSignIn("grok", undefined)).toBe(false);
    expect(instanceOffersSignIn("cursor", settings("cursor", ["CURSOR_API_KEY"]))).toBe(false);
    expect(instanceOffersSignIn("copilot", settings("copilot"))).toBe(false);
  });

  it("leaves a Claude instance routed past the login alone, such as a CLIProxyAPI hub's", () => {
    const hub = settings("claudeAgent", ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"]);
    expect(instanceOffersSignIn("claudeAgent", hub)).toBe(false);
    // The same variable on another driver means nothing to its login.
    expect(instanceOffersSignIn("codex", settings("codex", ["ANTHROPIC_BASE_URL"]))).toBe(true);
  });
});
